import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import batchesManifest from "../../resources/runbooks/batches/panel/manifest.json" with {
  type: "json",
};
import * as words from "../../resources/runbooks/batches/panel/messages.generated";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { launchChecking } from "./batchPanelChecking";
import { batchesPanel, CHANGES, PANEL, REPO, RUNNING } from "./batchPanelFixtures";
import { panelBody } from "./frames";
import { regionShot } from "./pictures";
import { readSavedData } from "./savedData";
import { focusOn, pressKey } from "./windowKeys";

/**
 * The approved plan "Fit on approval" and the ask that a batch whose changes already fit starts at
 * once: the app fits each approved change into the waiting batch as it is approved, several
 * crewmates rebuild at the same time, and Start now takes what fits without combining it again.
 *
 * - Promised result: with three changes that fit and two that clash, both clashing changes are told
 *   to rebuild together, and Start now opens a batch at the very commit the waiting batch stood on.
 * - Data: `launchChecking`'s project, paused with five changes waiting, two of them writing one
 *   file the third also writes; real git for the combine and the push, and a stand-in GitHub.
 * - Completion signal: the counts line's own words, the saved rebuilds, and the pull request the
 *   stand-in holds.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData, HOME and GitHub stand-in.
 */
test("Start now opens a batch from the changes that already fit while two clashing ones are rebuilt", async () => {
  test.setTimeout(3 * 60_000);
  const { launched, github, userDataDir, repoDir } = await launchChecking({
    paused: true,
    clashing: true,
  });
  const { page } = launched;
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repoDir, ...args], { stdio: "pipe" })
      .toString()
      .trim();
  const record = () =>
    readSavedData(userDataDir, (db) => new RepoRegistry(db, userDataDir).get(REPO)?.batch);
  try {
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-batches-line-practice]")).toHaveText(
      [
        words.batchesPanelPracticeFits({ count: 3 }),
        words.batchesPanelPracticeRebuilding({ count: 2 }),
      ].join(" · "),
      { timeout: 30_000 },
    );
    if (evidence) await regionShot(panel, join(evidence, "batches-panel-fit-after.png"));

    // Neither waits for the other: both were told to rebuild on the same three changes.
    const rebuilds = record()?.rebuilds ?? [];
    expect(rebuilds.map(({ taskId, members }) => [taskId, members.map((m) => m.taskId)])).toEqual([
      ["t-colors", ["t-parser", "t-export", "t-legend"]],
      ["t-order", ["t-parser", "t-export", "t-legend"]],
    ]);

    const waiting = git("rev-parse", "refs/infinitary/practice/head");
    github.setChecks(RUNNING.map((check) => ({ ...check })));
    const at = (stop: string) => body.locator(`[data-batches-stop="${stop}:${REPO}"]`);
    await focusOn(at("start-now"));
    await pressKey(at("start-now"), "Enter");
    await expect.poll(() => github.pulls().length, { timeout: 30_000 }).toBe(1);
    const branch = github.pulls()[0]?.branch as string;
    expect(git("rev-parse", `refs/heads/${branch}`)).toBe(waiting);
    expect(git("log", "--reverse", "--format=%s", `main..${branch}`).split("\n")).toEqual([
      CHANGES.parser,
      CHANGES.export,
      CHANGES.legend,
    ]);
    // Neither is lost: the batch says it left both out, and each is still being rebuilt
    // (docs/forge.md, "Batches form on time").
    await expect
      .poll(() => record()?.leftOut.map(({ taskId }) => taskId), { timeout: 20_000 })
      .toEqual(["t-colors", "t-order"]);
    expect(record()?.rebuilds?.map(({ taskId }) => taskId)).toEqual(["t-colors", "t-order"]);
    await expect(body.locator("[data-batches-open]")).toBeVisible();
    if (evidence) await regionShot(panel, join(evidence, "batches-panel-started-after.png"));
  } finally {
    await launched.close();
    await github.close();
  }
});
