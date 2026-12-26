import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { seedTask } from "../tasks/seedTask";
import { STANDING_ROW_CAP } from "./heartbeatHandoffs";
import { fixture, HOUR, T0 } from "./standingWork.fixture";

/**
 * What answers a heartbeat row (docs/automation.md, "A row's answer"), from the approved plan for
 * the captain's ask: "how can we treat that task as not progressing, and let first mate figure out
 * this solution by itself, especially during heartbeat?" The rule over every order of answers is
 * in `standingAnswers.bounded.test.ts`.
 */
const MINUTE = 60_000;
/** When the second beat after a look goes, before the row's standing time doubles. */
const NEXT = 2 * HOUR + 55 * MINUTE;

/** One idle task a beat showed at 2 hours. */
function shown() {
  const f = fixture();
  seedTask(f.tasks, { id: "a", title: "Rerun the evaluation", status: "idle", createdAt: T0 });
  f.at(2 * HOUR);
  f.beat().seen();
  f.at(2 * HOUR + MINUTE);
  return f;
}

const firstMateCard = (f: ReturnType<typeof fixture>, extra: Partial<Card>, related: string[]) => {
  f.cards.upsert({
    id: "heartbeat",
    author: "firstmate",
    priority: 1,
    title: "Run it on credits?",
    meta: "",
    body: "<p>The plan resets on Saturday.</p>",
    actions: [
      { id: "run", label: "Run it on credits" },
      { id: "wait", label: "Wait for the reset", default: true },
    ],
    status: "ready",
    createdAt: f.now(),
    ...extra,
  });
  f.tasks.capture.fileDecision({
    id: "ask",
    title: "Run it on credits?",
    cardId: "heartbeat",
    related,
  });
};

describe("a row the first mate let wait", () => {
  it("says beside its facts, the next time it comes, what was weighed, why and when to look again", () => {
    const f = shown();
    expect(f.letWait("a", T0 + 3 * HOUR)).toBe(
      `a: saved. It returns by ${new Date(T0 + 3 * HOUR).toISOString()} unless it moves first.`,
    );
    f.at(3 * HOUR);
    const text = f.beat().text();
    expect(text).toContain("you_let_it_wait:");
    expect(text).toContain("Run it on the other plan.");
    expect(text).toContain("The other plan cannot run this test.");
    expect(text).toContain(`look_again: "${new Date(T0 + 3 * HOUR).toISOString()}"`);
    expect(text).not.toContain("no_answer_since_that_look");
  });

  // A date the first mate set for itself is what hid INF-16711 for 45 hours.
  it("returns when its standing time doubles, whatever later time was given (INF-16711)", () => {
    const f = shown();
    expect(f.letWait("a", T0 + 45 * HOUR)).toContain(new Date(T0 + 4 * HOUR).toISOString());
    f.at(4 * HOUR - 1);
    expect(f.beat().due).toBe(false);
    f.at(4 * HOUR);
    expect(f.beat().due).toBe(true);
  });

  it("answers only what the row had shown: tasks past the page come on the next beat", () => {
    const f = fixture();
    seedTask(f.tasks, { id: "base", title: "Base", status: "idle", createdAt: T0 });
    for (let one = 0; one < STANDING_ROW_CAP + 2; one += 1)
      seedTask(f.tasks, {
        id: `w${one}`,
        title: `Waiter ${one}`,
        status: "idle",
        blockedBy: ["base"],
      });
    f.at(2 * HOUR);
    f.beat().seen();
    expect(f.letWait("base")).toBe(
      "base: saved. It returns on the next heartbeat with what it has not shown you yet.",
    );
    f.at(NEXT);
    expect(f.beat().due).toBe(true);
    f.beat().seen();
    expect(f.letWait("base")).toContain("It returns by");
    expect(f.beat().due).toBe(false);
  });

  it("is refused without a reason, for a past time, for a row no beat showed and for no row", () => {
    const f = shown();
    expect(f.letWait("a", T0)).toContain("not saved. look_again takes a future ISO time");
    expect(f.letWait("gone")).toContain("not saved. It is no standing row now");
    seedTask(f.tasks, { id: "b", title: "Another", status: "idle", createdAt: T0 });
    expect(f.letWait("b")).toContain("not saved. No heartbeat has shown you this row yet.");
    f.at(NEXT);
    expect(f.beat().text()).not.toContain("you_let_it_wait");
  });
});

describe("a row the first mate steered or asked about", () => {
  it("shows the steer once its standing time doubles", () => {
    const f = shown();
    f.steer("a");
    f.at(NEXT);
    expect(f.beat().due).toBe(false);
    f.at(4 * HOUR);
    expect(f.beat().text()).toContain("Run the check that is left, then report.");
  });

  it("is not answered by a steer sent before the look", () => {
    const f = fixture();
    seedTask(f.tasks, { id: "a", title: "Rerun the evaluation", status: "idle", createdAt: T0 });
    f.at(HOUR);
    f.steer("a");
    f.at(2 * HOUR);
    f.beat().seen();
    f.at(NEXT);
    expect(f.beat().text()).toContain("no_answer_since_that_look: true");
  });

  it("is answered by the first mate's card while it names the task and is open", () => {
    const f = shown();
    firstMateCard(f, {}, ["a"]);
    f.at(NEXT);
    expect(f.beat().due).toBe(false);
    f.cards.resolve("heartbeat", "wait");
    expect(f.beat().due).toBe(true);
  });

  it.each<[string, Partial<Card>, string[]]>([
    ["a card about other work", {}, []],
    [
      "a note with nothing to choose",
      { actions: [{ id: "ok", label: "Got it", default: true }] },
      ["a"],
    ],
  ])("is not answered by %s", (_what, extra, related) => {
    const f = shown();
    firstMateCard(f, extra, related);
    f.at(NEXT);
    expect(f.beat().due).toBe(true);
  });
});
