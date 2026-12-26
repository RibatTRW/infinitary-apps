import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { BatchHostForge } from "../../../tests/helpers/batchHost";
import { change, type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { practiceAt, report } from "../../../tests/helpers/practiceAt";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { Batches } from "./batches";
import { type Combined, type CombineInput, combine } from "./combine";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/waiting-batch-tip.md): real git against a bare host.
vi.setConfig({ testTimeout: 10_000 });

// Intent: INF-19268's approved plan ("Fit on approval": the app keeps the waiting batch's tip and
// tries only the change that was approved), and the ask that a batch whose changes already fit
// starts at once: it takes the changes on the tip and combines nothing again, a start pressed while
// a change is tried leaves that one to the next batch, and one after the default branch moved takes
// the changes that still go along.

const page = (at: Host, name: string, approvedAt: number) =>
  change(at, {
    taskId: `task-${name}`,
    title: `feat(${name}): a ${name} page`,
    files: { [`src/${name}.ts`]: `export const ${name} = "${name}";\n` },
    approvedAt,
  });

/** Someone else's work, landed on the default branch where the project lives. */
function lands(at: Host, path: string, text: string) {
  run(at.work, "fetch", "--quiet", "origin");
  run(at.work, "checkout", "--quiet", "-B", "newer", "origin/main");
  write(at.work, path, text);
  run(at.work, "add", "-A");
  run(at.work, "commit", "--quiet", "-m", "feat: work landed alone");
  run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  return run(at.work, "rev-parse", "HEAD");
}

const tried = (reads: readonly CombineInput[]) =>
  reads.flatMap(({ changes }) => changes.map(({ taskId }) => taskId));
const ids = (changes: readonly Pick<BatchChange, "taskId">[] | undefined) =>
  changes?.map(({ taskId }) => taskId);

describe("the waiting batch's tip", () => {
  it("is read back after a restart: only a change approved since is tried, and the batch holds all", async () => {
    const at = host();
    const line = [page(at, "title", 1_000), page(at, "legend", 2_000)];
    await practiceAt(at, { line }).run();

    const reads: CombineInput[] = [];
    const after = practiceAt(at, { line: [...line, page(at, "rows", 3_000)] }, reads);
    await after.run();
    expect(tried(reads)).toEqual(["task-rows"]);
    const batch = await after.form();
    expect(ids(batch?.members)).toEqual(["task-title", "task-legend", "task-rows"]);
    for (const name of ["title", "legend", "rows"])
      expect(run(at.home, "show", `${batch?.head}:src/${name}.ts`)).toBe(
        `export const ${name} = "${name}";`,
      );
  });

  it("starts a batch from what fits while another change is being tried, and leaves that one for the next", async () => {
    const at = host();
    const reads: CombineInput[] = [];
    const rows = page(at, "rows", 3_000);
    let batch: Combined | undefined;
    const home = practiceAt(
      at,
      { line: [page(at, "title", 1_000), page(at, "legend", 2_000)] },
      reads,
      ...[undefined, undefined, undefined],
      async () => {
        if (!batch && reads.at(-1)?.changes[0]?.taskId === "task-rows") batch = await home.form();
      },
    );
    await home.run();
    home.set({ line: [...home.record().line, rows] });
    await home.run();
    expect(ids(batch?.members)).toEqual(["task-title", "task-legend"]);
    expect(batch?.leftOut).toEqual([]);
    expect(run(at.home, "ls-tree", "--name-only", batch?.head ?? "", "src/rows.ts")).toBe("");
  });

  it("starts a batch after the default branch moved from the changes up to the first that no longer fits, trying none", async () => {
    const at = host();
    const reads: CombineInput[] = [];
    const line = [
      page(at, "title", 1_000),
      report(at, "task-report", "'date', 'total', 'tax'", 2_000),
      page(at, "legend", 3_000),
    ];
    const home = practiceAt(at, { line }, reads);
    await home.run();
    const main = lands(at, "src/report.ts", "export const rows = ['date', 'total', 'fee'];\n");
    reads.length = 0;

    const batch = await home.form();
    expect(tried(reads)).toEqual([]);
    expect(batch?.base).toBe(main);
    expect(ids(batch?.members)).toEqual(["task-title"]);
    expect(run(at.home, "show", `${batch?.head}:src/report.ts`)).toBe(
      "export const rows = ['date', 'total', 'fee'];",
    );

    // Not started yet, the next run tries only the two behind it, and tells the one that clashes.
    await home.run();
    expect(tried(reads)).toEqual(["task-report", "task-legend"]);
    expect(home.told.map(({ taskId }) => taskId)).toEqual(["task-report"]);
  });

  it("saves an approval, a withdrawal and Pause while a change is being tried, and ends holding what still stands", async () => {
    const at = host();
    const line = [
      page(at, "title", 1_000),
      page(at, "legend", 2_000),
      page(at, "rows", 3_000),
    ] as const;
    const [title, legend, rows] = line;
    const db = freshDatabase();
    const repos = new RepoRegistry(db, at.home);
    seedProject(db, {
      id: "repo-meter",
      name: "meter",
      path: at.home,
      origin: at.bare,
      delivery: "queue-pr",
    });
    const forge = new BatchHostForge();
    const approved = new Set<string>();
    /** The try of the legend change, held until the test lets it go. */
    let reached = () => {};
    let letGo = () => {};
    const trying = new Promise<void>((resolve) => (reached = resolve));
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const batches = new Batches({
      repos,
      forgeFor: () => forge,
      now: () => Date.UTC(2026, 11, 26),
      approved: (taskId, head) => approved.has(`${taskId} ${head}`),
      live: () => true,
      story: async () => ({ region: "", projectText: "" }),
      settle: () => {},
      sentBack: () => {},
      addressMoved: () => {},
      held: () => {},
      note: () => {},
      taskNote: () => {},
      rebuild: () => {},
      practice: true,
      combine: async (input) => {
        const made = await combine(input);
        if (input.changes[0]?.taskId === "task-legend") {
          reached();
          await held;
        }
        return made;
      },
    });
    const approve = (one: BatchChange) => {
      approved.add(`${one.taskId} ${one.head}`);
      return batches.enqueue("repo-meter", one);
    };
    const record = () => batches.record("repo-meter");
    await batches.control("repo-meter", { control: "pause" });
    await approve(title);
    await approve(legend);
    void batches.pass("repo-meter");
    await trying;

    // Each write is asked and saved while that try still runs.
    await approve(rows);
    await batches.control("repo-meter", { control: "resume" });
    await batches.control("repo-meter", { control: "pause" });
    approved.delete(`task-title ${title.head}`);
    await batches.withdraw("repo-meter", "task-title");
    expect(record().paused).toBeDefined();
    expect(ids(record().line)).toEqual(["task-legend", "task-rows"]);

    letGo();
    await batches.pass("repo-meter");
    await batches.fitted("repo-meter");
    expect(record().checked?.entries.map(({ taskId, state }) => [taskId, state])).toEqual([
      ["task-legend", "fits"],
      ["task-rows", "fits"],
    ]);
    const tip = run(at.home, "rev-parse", "refs/infinitary/practice/head");
    expect(run(at.home, "ls-tree", "--name-only", tip, "src/").split("\n")).toEqual([
      "src/legend.ts",
      "src/parser.ts",
      "src/report.ts",
      "src/rows.ts",
    ]);
    db.close();
  });
});
