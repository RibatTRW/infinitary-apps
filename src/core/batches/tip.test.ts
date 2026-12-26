import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { change, type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { practiceAt, report } from "../../../tests/helpers/practiceAt";
import type { Combined, CombineInput } from "./combine";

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
});
