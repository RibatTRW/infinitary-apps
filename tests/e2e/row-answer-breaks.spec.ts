import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";

const O = "src/core/orchestrator";
const UNIT = [
  `${O}/standingAnswers.test.ts`,
  `${O}/standingAnswers.bounded.test.ts`,
  `${O}/standingWork.test.ts`,
  `${O}/standingWork.bounded.test.ts`,
  `${O}/heartbeat.test.ts`,
];
const STALLS = "tests/heartbeat-stalls.integration.test.ts";
const A = `${O}/standingAnswers.ts`;
const H = `${O}/heartbeatHandoffs.ts`;
const L = `${O}/idleLadder.ts`;
const C = `${O}/captainAnswers.ts`;
const SEAT = `${O}/firstmateAgent.seat.test.ts`;
const BREAKS: [string, string, string, string, string[]][] = [
  ["a shown row is not due again without an answer", A, 'look === undefined ? "due" : "unanswered"', 'look === undefined ? "due" : undefined', [...UNIT, STALLS]],
  ["a later look_again holds the row past its doubling", A, "    const turn = this.turnOf(row, clock);\n", "    const held = this.host.inbox.looks.waitOn(row.id);\n    if (held?.again !== undefined && this.now < held.again) return undefined;\n    const turn = this.turnOf(row, clock);\n", UNIT],
  ["a sooner look_again is ignored", A, '? "again" : undefined', "? undefined : undefined", UNIT],
  ["a declared wait answers nothing", A, "wait && wait.at >= look", "wait && wait.at < 0", [...UNIT, STALLS]],
  ["a declared wait covers clocks the row never showed", A, "    if (look !== undefined && wait && wait.at >= look)", "    if ((this.host.inbox.looks.waitOn(row.id)?.at ?? 0) >= turn) return undefined;\n    if (look !== undefined && wait && wait.at >= look)", UNIT],
  ["a steer answers nothing", A, "return this.steer(task, since) !== undefined;", "return false;", UNIT],
  ["a steer from before the look answers it", A, "return this.steer(task, since) !== undefined;", "return this.steer(task, 0) !== undefined;", UNIT],
  ["an open card answers nothing", A, "return this.asked.has(id);", "return false;", [...UNIT, STALLS]],
  ["a note with nothing to choose counts as asking", L, 'if (cardWord(card) !== "decision" || mergeHeldOn(card)) continue;', "if (mergeHeldOn(card)) continue;", UNIT],
  ["a merge card the app holds counts as asking", L, 'if (cardWord(card) !== "decision" || mergeHeldOn(card)) continue;', 'if (cardWord(card) !== "decision") continue;', UNIT],
  ["a first mate card's related tasks are not read", L, '...(card.author === "firstmate" ? tasks.capture.cardRelated(card.id) : []),', "", [...UNIT, STALLS]],
  ["a card the captain put off no longer asks", L, "...(this.host.putOffCards?.() ?? [])", "", UNIT],
  ["the captain's answer on a card that named the task is not read", C, 'if (link.type !== "related") return [];', "if (link) return [];", [...UNIT, STALLS]],
  ["a withdrawn card counts as the captain's answer", "src/core/storage/taskEventStore.ts", "json_extract(ended.data_json, '$.reason') = 'answered'", "json_extract(ended.data_json, '$.reason') IN ('answered', 'superseded')", [...UNIT, STALLS]],
  ["an answer counts for a task the card did not name", "src/core/storage/taskEventStore.ts", "AND named.value = ?)", "AND ? <> '')", UNIT],
  ["parked work comes back after the captain answered about it", `${O}/standingWork.ts`, "latestCaptainAnswer(tasks, record.id)?.at ?? 0", "tasks.turns.latestCardAnswer(record.id)?.at ?? 0", UNIT],
  ["the row does not show the captain's answer", `${O}/standingWorkText.ts`, "latestCaptainAnswer(tasks, task.id)", "tasks.turns.latestCardAnswer(task.id)", UNIT],
  ["a task behind a row is told it needs no answer", H, "return shownOn.length > 0", "return shownOn.length < 0", UNIT],
  ["let_wait is served while Heartbeat is off", `${O}/firstmateTools.ts`, "...(letRowsWait ? [createLetWaitTool(letRowsWait)] : []),", "createLetWaitTool(letRowsWait ?? (() => '')),", [SEAT]],
  ["an open conversation keeps its old tools", `${O}/firstmateAgent.ts`, "    this.seat.reattachWhenIdle();\n", "", [SEAT]],
  ["a wait is saved for a past time", H, "if (again !== undefined && !(again > now))", "if (false)", UNIT],
  ["a wait is saved without its reason", H, "if (!weighed || !why)", "if (false)", UNIT],
  ["the last answer is not on the row", `${O}/standingWorkText.ts`, "you_let_it_wait:", "waited:", UNIT],
  ["the heartbeat's look is saved as an answer", H, "if (owed.has(id)) looks.noteInspection(id, now, row.id);", "{ looks.noteInspection(id, now, row.id); looks.noteWait(row.id, { at: now, weighed: '-', why: '-' }); }", UNIT],
  ["the saved answer has no column", "src/core/storage/migration-steps/heartbeat-answers.ts", '"answer"', '"other"', ["src/core/storage/inboxMigrations.test.ts"]],
];

const TOK = "import { pathToFileURL } from \"node:url\";\nconst { openModuleRunner, REPO_ROOT } = await import(pathToFileURL(process.cwd()+\"/scripts/moduleRunner.ts\").href);\nconst r = await openModuleRunner();\nconst { firstmateTools } = await r.import(REPO_ROOT+\"/tests/helpers/firstmateTools.ts\");\nconst { piToolsOf } = await r.import(REPO_ROOT+\"/src/core/pi/toolSpec.ts\");\nconst { fixedTokens } = await r.import(REPO_ROOT+\"/tests/helpers/promptBudget.ts\");\nconst { buildFirstmateSystemPrompt } = await r.import(REPO_ROOT+\"/src/core/pi/piResources.ts\");\nconst tools = piToolsOf(await firstmateTools());\nconst systemPrompt = buildFirstmateSystemPrompt();\nconsole.log(fixedTokens({systemPrompt, tools}), fixedTokens({systemPrompt, tools: tools.filter(t=>t.name!==\"let_wait\")}));\nawait r.close(); process.exit(0);\n";
const root = process.cwd();
const run = (cwd: string, files: string[]) =>
  new Promise<string>((done) => {
    const out = join(cwd, "result.json");
    const { VITEST: _v, VITEST_POOL_ID: _p, VITEST_WORKER_ID: _w, NODE_OPTIONS: _n, ...env } = process.env;
    const child = spawn(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", ...files, "--reporter=json", `--outputFile=${out}`, "--retry=0", "--maxWorkers=2"],
      { cwd, env, stdio: ["ignore", "ignore", "pipe"] },
    );
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", () => {
      try {
        const r = JSON.parse(readFileSync(out, "utf8"));
        const failed = r.testResults.flatMap((f: any) =>
          f.assertionResults.filter((t: any) => t.status === "failed").map((t: any) => `${f.name.split("/").pop()} | ${t.fullName} | ${String(t.failureMessages[0]).split("\n").slice(0, 1).join(" ").slice(0, 260)}`),
        );
        done(`${r.numPassedTests} passed, ${r.numFailedTests} failed\n${failed.map((f: string) => `    ${f}`).join("\n")}`);
      } catch {
        done(`no result: ${err.slice(0, 1500)}`);
      }
    });
  });

test("fails each deliberate break", async () => {
  test.setTimeout(60 * 60_000);
  const jobs: [string, string, string, string, string[]][] = [
    ["nothing broken", A, "", "", [...UNIT, STALLS, SEAT, "src/core/storage/inboxMigrations.test.ts"]],
    ...BREAKS,
  ];
  const said: string[] = [];
  writeFileSync(join(root, "tok.mts"), TOK);
  console.log(`TOKENS ${execFileSync(process.execPath, ["tok.mts"], { cwd: root, encoding: "utf8" })}`);
  const one = async (n: number) => {
    const [name, file, from, to, files] = jobs[n]!;
    const dir = join(scratchDir("row-breaks-"), "copy");
    execFileSync("git", ["worktree", "add", "--detach", "-q", dir, "HEAD"], { cwd: root });
    // Generated files are ignored by git, so a new worktree lacks them.
    const made = execFileSync("git", ["ls-files", "-oi", "--exclude-standard", "-z", "src", "scripts", "tests", "resources"], { cwd: root, encoding: "utf8" });
    for (const file of made.split("\0").filter(Boolean)) cpSync(join(root, file), join(dir, file), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const path = join(dir, file);
    const text = readFileSync(path, "utf8");
    if (!text.includes(from)) return void (said[n] = `## ${name}: TEXT NOT FOUND`);
    writeFileSync(path, text.replace(from, () => to));
    said[n] = `## ${name}: ${await run(dir, files)}`;
    console.log(said[n]);
    execFileSync("git", ["worktree", "remove", "--force", dir], { cwd: root });
  };
  let next = 0;
  await Promise.all([0].map(async () => { while (next < jobs.length) await one(next++); }));
  const evidence = test.info().outputPath("evidence");
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, "row-answer-breaks.txt"), said.join("\n"));
  console.log(`ROW BREAKS\n${said.join("\n")}\nEND ROW BREAKS`);
  expect(said[0]).toContain(" 0 failed");
  expect(said.slice(1).filter((s) => /TEXT NOT FOUND|no result| 0 failed/.test(s))).toEqual([]);
});
