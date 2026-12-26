import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { SEAT_COMMAND_TOOL_NAME } from "../../src/core/axi/seatCommands";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { CLAUDE_CREW_ACCOUNT, launchClaudeCrew } from "./claudeCrew";
import { type LaunchedApp, SHORT_TICK } from "./launch";
import { type Scenario, startMockProvider } from "./mockProvider";
import { sinceLastUser } from "./providerRequest";
import { say } from "./claudeSeat";
import { settingRow } from "./settings";

const HOUR = 3600_000;
const ASKED = "Heartbeat: a scheduled turn";
const WEIGHED = "Run it on the other plan.";
const WHY = "The other plan cannot run this audit.";

for (const mode of ["tools", "commands"] as const) {
  test(`the running app brings an unanswered row back and keeps a wait's answer over a restart, on ${mode}`, async () => {
    test.setTimeout(6 * 60_000);
    const userDataDir = scratchDir("infinitary-row-answers-");
    const db = openDatabase(userDataDir);
    const begun = Date.now() - 3 * HOUR;
    const tasks = new TaskService({ db, now: () => begun });
    seedTask(tasks, {
      id: "standing",
      title: "Audit the rivet ledger",
      status: "idle",
      accountId: CLAUDE_CREW_ACCOUNT,
      outcome: "The rest waits for the plan's reset.",
    });
    expect(
      tasks.turns.hold("standing", {
        until: Date.now() + 2 * HOUR,
        reason: "The Claude plan is spent; go on when it resets",
      }).ok,
    ).toBe(true);
    const row = tasks.get("standing")?.key as string;

    const beats: string[] = [];
    const answers: string[] = [];
    /** Whether each captain turn was served the way to let a row wait: before Heartbeat, on it, off it. */
    const served = new Map<string, boolean>();
    let again: number | undefined;
    let letWait = false;
    const firstmate: Scenario =
      () =>
      ({ body, isFirstmate, wantsStream }) => {
        if (!isFirstmate || !wantsStream) return undefined;
        const { user, results } = sinceLastUser(body);
        const word = mode === "tools" ? "let_wait" : "let-wait";
        const asked = /How is the harbor [^?]*\?/.exec(user)?.[0];
        // A changed schedule quotes the start of a beat's words; only a beat carries the list.
        const beat = user.includes(ASKED) && user.includes("standing_work:");
        if (asked && !beat) {
          const { tools = [], messages } = JSON.parse(body) as { tools?: unknown[]; messages: unknown[] };
          // The small classifier's request holds the same words and no tools.
          if (tools.length && !served.has(asked))
            served.set(asked, JSON.stringify([tools, messages[0]]).includes(word));
          return { text: "Aye." };
        }
        if (!beat) return undefined;
        if (results.length) {
          answers.push(results.join("\n"));
          return { text: "Found: one row, left to wait." };
        }
        beats.push(user.slice(user.lastIndexOf(ASKED)));
        if (!letWait) return { text: "Found: one row." };
        letWait = false;
        again = Date.now() + 75_000;
        const rows = [
          { row, weighed: WEIGHED, why: WHY, look_again: new Date(again).toISOString() },
        ];
        return {
          calls: [
            mode === "tools"
              ? { name: "let_wait", args: { rows } }
              : {
                  name: SEAT_COMMAND_TOOL_NAME,
                  args: {
                    command: `infinitary-task-axi let-wait --rows '${JSON.stringify(rows)}'`,
                  },
                },
          ],
        };
      };
    const mockProvider = await startMockProvider({ scenarios: [firstmate] });
    const launch = () =>
      launchClaudeCrew({
        userDataDir,
        reuseMockProvider: mockProvider,
        allowance: { percentRemaining: 0, credits: { state: "available", usedPercent: 12 } },
        env: { ...SHORT_TICK, INFINITARY_APP_TOOL_COMMANDS: mode === "tools" ? "none" : "all" },
      });
    const next = () =>
      db.prepare("SELECT next_fire AS at FROM schedules WHERE id = 'heartbeat'").get() as {
        at: number;
      };
    // Heartbeat's own times are 55 minutes apart: only that wait is cut short.
    const comeDue = () => {
      db.prepare(
        "UPDATE schedule_runs SET fired_at = fired_at - 3300000 WHERE schedule_id = 'heartbeat'",
      ).run();
      db.prepare("UPDATE schedules SET next_fire = ? WHERE id = 'heartbeat'").run(Date.now());
    };
    const asks = async (page: Page, words: string) => {
      await say(page, words);
      await expect.poll(() => served.has(words), { timeout: 60_000 }).toBe(true);
      return served.get(words);
    };
    const turn = async (page: Page, on: "true" | "false") => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Runbooks", exact: true }).click();
      const control = settingRow(page, "runbook-heartbeat").getByRole("switch");
      if ((await control.getAttribute("aria-checked")) !== on) await control.click();
      await expect(control).toHaveAttribute("aria-checked", on);
      await page.keyboard.press("Escape");
    };
    let app: LaunchedApp | undefined;
    try {
      app = await launch();
      expect(await asks(app.page, "How is the harbor before Heartbeat?")).toBe(false);
      await turn(app.page, "true");
      expect(await asks(app.page, "How is the harbor with Heartbeat on?")).toBe(true);
      await expect
        .poll(() => db.prepare("SELECT state FROM schedules WHERE id = 'heartbeat'").get())
        .toEqual({ state: "enabled" });
      comeDue();
      await expect.poll(() => beats.length, { timeout: 90_000 }).toBe(1);
      expect(beats[0]).toContain(row);
      expect(beats[0]).not.toContain("no_answer_since_that_look");

      await expect.poll(() => next().at > Date.now(), { timeout: 60_000 }).toBe(true);
      letWait = true;
      comeDue();
      await expect.poll(() => beats.length, { timeout: 90_000 }).toBe(2);
      expect(beats[1]).toContain(row);
      expect(beats[1]).toContain("no_answer_since_that_look");
      await expect.poll(() => answers.length, { timeout: 60_000 }).toBe(1);
      expect(answers[0]).toContain(`${row}: saved. It returns by`);

      // Answered, and sooner than the time it gave: ten ticks send no beat about it.
      await expect.poll(() => next().at > Date.now(), { timeout: 60_000 }).toBe(true);
      comeDue();
      await app.page.waitForTimeout(20_000);
      const quiet = beats.length;
      expect(Date.now()).toBeLessThan(again as number);
      expect(quiet).toBe(2);

      await app.close();
      app = undefined;
      app = await launch();
      await expect.poll(() => Date.now() > (again as number), { timeout: 120_000 }).toBe(true);
      comeDue();
      await expect.poll(() => beats.length, { timeout: 90_000 }).toBe(3);
      expect(beats[2]).toContain("you_let_it_wait");
      expect(beats[2]).toContain(WEIGHED);
      expect(beats[2]).toContain(WHY);
      await turn(app.page, "false");
      expect(await asks(app.page, "How is the harbor with Heartbeat off again?")).toBe(false);
    } finally {
      const out = test.info().outputPath("evidence");
      mkdirSync(out, { recursive: true });
      writeFileSync(
        join(out, `row-answers-${mode}.txt`),
        [
          `First mate on ${mode}. The beats as the stand-in first mate model received them from the built app.`,
          `######## let_wait served to a captain turn before Heartbeat was on, while on, and after it went off\n${[...served].map(([words, held]) => `${words} ${held}`).join("\n")}`,
          ...beats.map((beat, index) => `######## beat ${index + 1}\n${beat}`),
          `######## what let_wait answered\n${answers.join("\n---\n")}`,
          `######## the saved look\n${JSON.stringify(db.prepare("SELECT ref, once_key, at, answer FROM inbox_once WHERE once_key LIKE 'heartbeat-inspection%'").all(), null, 1)}`,
        ].join("\n\n"),
      );
      await app?.close();
      db.close();
      await mockProvider.close();
    }
  });
}
