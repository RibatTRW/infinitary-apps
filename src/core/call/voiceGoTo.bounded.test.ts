import type { CardPlace, OwnCardPlace } from "@shared/cardPlace";
import type { CallLive } from "@shared/liveVoice";
import { describe, expect, it } from "vitest";
import { GO_TO_REFUSALS, moveRefusedResult } from "../prompts/liveVoiceCall";
import type { CallCard } from "./callCards";
import { Calls } from "./calls";
import type { VoiceCardHost } from "./voiceCardActs";
import type { VoiceEvents, VoiceSession } from "./voiceSession";

/**
 * Formal verification, bounded check (SCR-2871, part voice-picks-card of
 * SCR-2865's approved plan). The rule, from the plan: a go-to brings forward
 * only the card the voice named by its handle on the cards list, or for a
 * row the automation card that draws it, or moves nothing and tells the
 * voice why; it brings one forward only when the voice says that card alone
 * fits the captain's words and gives, for each thing they named, words that
 * stand on that card's own line of the list; a handle keeps naming the same card for the whole call, so once
 * that card closes the handle names nothing.
 *
 * Every stack of three cards, each absent, on the stack, put aside, waiting
 * for a merge, a close-out or an answer, ended, or (for two of them) a row
 * inside the first, runs on the real `Calls`, after an opening list that
 * gave the handles in another order. Each stack is pressed with every handle
 * the call gave, one it never gave, none, and loose words, on a window or
 * phone that takes ids and on one that does not. What each press should do
 * is worked out by `expectedOf` from the rule and the opening list's order,
 * never from the code under test.
 */

type Id = "card-wrap" | "card-sweep" | "card-polish";

const TITLES: Record<Id, string> = {
  "card-wrap": "Merge the button wrapping fix?",
  "card-sweep": "Morning sweep: 3 changes merged",
  "card-polish": "Translate the new words into Polish",
};

/** The opening list's order, which gives the handles: c1 is the sweep, c2 the Polish card, c3 the wrap fix. */
const OPENING: readonly Id[] = ["card-sweep", "card-polish", "card-wrap"];

/** The holder of every row in a stack. */
const HOLDER: Id = "card-sweep";

type Spot =
  | "absent"
  | "on_stack"
  | "aside"
  | "waiting-merge"
  | "waiting-close-out"
  | "waiting-answer"
  | "ended"
  | "inside";

const OWN_SPOTS: readonly Spot[] = [
  "absent",
  "on_stack",
  "aside",
  "waiting-merge",
  "waiting-close-out",
  "waiting-answer",
  "ended",
];
const ROW_SPOTS: readonly Spot[] = [...OWN_SPOTS, "inside"];

function ownPlace(spot: Spot): OwnCardPlace {
  if (spot === "aside") return { place: "aside" };
  if (spot === "waiting-merge") return { place: "waiting", wait: { for: "merge" } };
  if (spot === "waiting-answer") return { place: "waiting", wait: { for: "answer" } };
  if (spot === "waiting-close-out")
    return {
      place: "waiting",
      wait: { for: "close-out", writer: { kind: "crewmate", taskId: "t1" } },
    };
  return { place: "on_stack" };
}

type Stack = Record<Id, Spot>;

function placeOf(stack: Stack, id: Id): CardPlace | undefined {
  const spot = stack[id];
  if (spot === "absent") return undefined;
  if (spot === "ended") return { place: "ended" };
  if (spot === "inside")
    return { place: "inside", holder: HOLDER, holderPlace: ownPlace(stack[HOLDER]) };
  return ownPlace(spot);
}

function* stacks(): Generator<Stack> {
  for (const holder of OWN_SPOTS)
    for (const polish of ROW_SPOTS)
      for (const wrap of ROW_SPOTS) {
        const open = holder !== "absent" && holder !== "ended";
        // A row stands only inside an open automation card.
        if (!open && (polish === "inside" || wrap === "inside")) continue;
        yield { "card-sweep": holder, "card-polish": polish, "card-wrap": wrap };
      }
}

const listOf = (stack: Stack): CallCard[] =>
  (["card-wrap", "card-sweep", "card-polish"] as const).flatMap((id) => {
    const place = placeOf(stack, id);
    return place ? [{ id, title: TITLES[id], task: `Task for ${TITLES[id]}`, place }] : [];
  });

/** What the voice may press as the card: each handle the opening list gave, one it never gave, none, a handle in other case and spacing, and loose words. */
const SAID = ["c1", "c2", "c3", "c4", "", " C2 ", "the Polish one"] as const;

/** What the voice may say fits: nothing given, none, each set of the three handles, one never given beside a real one, other joins, and whole titles in place of handles. */
const FITS = [
  undefined,
  "",
  "none",
  "c1",
  "c2",
  "c3",
  "c1|c2",
  "c1|c3",
  "c2|c3",
  "c1|c2|c3",
  "c2|c4",
  " C2 , c3 ",
  // Gemini 3.8 Live gave whole titles in place of handles.
  "Translate the new words into Polish",
  "Translate the new words into Polish | Merge the button wrapping fix?",
  "Merge the button wrapping fix?, c1",
] as const;

/** A part of what the voice quotes: words, and the stacks' cards whose line holds them, or none. */
type Quote = { words: string; on: (stack: Stack, id: Id) => boolean } | "none";

const only = (id: Id) => (_stack: Stack, own: Id) => own === id;
const nowhere = () => false;

/** What the voice may quote for the things the captain named, and each quote in it; no quotes when it gave none that can be read. */
const QUOTES: readonly { given: string | undefined; quotes?: readonly Quote[] }[] = [
  { given: undefined },
  { given: "" },
  { given: "button wrapping" },
  { given: " = button wrapping" },
  { given: "wrapping = button wrapping | a widget" },
  { given: "widget = none", quotes: ["none"] },
  { given: "widget =", quotes: ["none"] },
  {
    given: "wrapping = button wrapping | widget = None.",
    quotes: [{ words: "button wrapping", on: only("card-wrap") }, "none"],
  },
  {
    given: 'folding buttons = "Button  Wrapping"',
    quotes: [{ words: '"Button  Wrapping"', on: only("card-wrap") }],
  },
  {
    given: "language = POLISH. | words = the new words",
    quotes: [
      { words: "POLISH.", on: only("card-polish") },
      { words: "the new words", on: only("card-polish") },
    ],
  },
  {
    given: "fix = merge the button | language = Polish",
    quotes: [
      { words: "merge the button", on: only("card-wrap") },
      { words: "Polish", on: only("card-polish") },
    ],
  },
  // Part of a word, and words the title holds apart, are not on the line.
  { given: "it = wrap", quotes: [{ words: "wrap", on: nowhere }] },
  { given: "it = merge fix", quotes: [{ words: "merge fix", on: nowhere }] },
  {
    given: "put aside = put aside",
    quotes: [{ words: "put aside", on: (stack, id) => stack[id] === "aside" }],
  },
];

const PLACE_WORDS: Partial<Record<Spot, string>> = {
  on_stack: "on the stack",
  aside: "put aside",
  "waiting-merge": "off the stack until its change merges",
  "waiting-close-out": "off the stack until a turn ends",
  "waiting-answer": "off the stack until its author answers",
  inside: "a row inside c1, which comes forward with it",
};

/** What the list says of a card after its handle. */
const lineOf = (stack: Stack, id: Id) =>
  `"${TITLES[id]}" (task "Task for ${TITLES[id]}"; ${PLACE_WORDS[stack[id]]})`;

/**
 * What the rule says a weighed go-to naming `said` does: the card it brings
 * forward, or the titles the voice is told, that none fits, or what its quotes lack.
 */
function weighedOf(
  stack: Stack,
  said: string,
  fits: (typeof FITS)[number],
  quoted: (typeof QUOTES)[number],
): { card: Id } | { result: string } {
  const card = expectedOf(stack, said);
  if (!card) return { result: moveRefusedResult(GO_TO_REFUSALS.noHandle(said.trim())) };
  if (fits === undefined) return { result: GO_TO_REFUSALS.notWeighed };
  const own = OPENING[Number(said.trim().slice(1)) - 1] as Id;
  const handles =
    OPENING.reduce((left, id, at) => left.replace(TITLES[id], `c${at + 1}`), fits as string)
      .toLowerCase()
      .match(/c\d/g) ?? [];
  if (handles.length === 0) return { result: GO_TO_REFUSALS.noneFits(TITLES[own]) };
  // Two rows of one automation card, or a row and that card, bring the same card.
  const brought = new Map<Id, string>([[card, TITLES[own]]]);
  for (const handle of handles) {
    const other = expectedOf(stack, handle);
    if (other && !brought.has(other))
      brought.set(other, TITLES[OPENING[Number(handle.slice(1)) - 1] as Id]);
  }
  if (brought.size > 1) return { result: GO_TO_REFUSALS.severalFit([...brought.values()]) };
  const line = lineOf(stack, own);
  if (!quoted.quotes) return { result: GO_TO_REFUSALS.quotesUnsaid(line) };
  if (quoted.quotes.includes("none")) return { result: GO_TO_REFUSALS.noneFits(TITLES[own]) };
  const absent = quoted.quotes.find((quote) => quote !== "none" && !quote.on(stack, own));
  if (absent && absent !== "none") return { result: GO_TO_REFUSALS.notQuoted(absent.words, line) };
  return { card };
}

/** What the rule says a press of `said` does on `stack`: the card it brings forward, or nothing. */
function expectedOf(stack: Stack, said: string): Id | undefined {
  const handle = said.trim().toLowerCase();
  const named = /^c[1-3]$/.test(handle) ? OPENING[Number(handle.slice(1)) - 1] : undefined;
  if (!named) return undefined;
  const spot = stack[named];
  if (spot === "absent" || spot === "ended") return undefined;
  if (spot !== "inside") return named;
  const holder = stack[HOLDER];
  return holder === "absent" || holder === "ended" ? undefined : HOLDER;
}

type Outcome = { pushed?: { card?: string; cardId?: string }; result?: string };

type Press = { said: string; fits?: string | undefined; quotes?: string | undefined };

async function run(
  stack: Stack,
  ids: boolean,
  presses: readonly Press[],
): Promise<{ outcomes: Outcome[]; lists: string[] }> {
  let listed: CallCard[] = OPENING.map((id) => ({
    id,
    title: TITLES[id],
    place: { place: "on_stack" },
  }));
  const results = new Map<string, string>();
  const lists: string[] = [];
  const host: VoiceCardHost = {
    card: () => undefined,
    draft: (cardId) => ({ cardId, revision: 0, answers: [], words: "", notes: [] }),
    changeDraft: () => ({ refused: "closed" }),
    holds: () => ({
      allowanceActions: [],
      validationDecision: false,
      stepCard: false,
      skippingReviews: [],
    }),
    press: () => ({}),
    pressNote: () => ({}),
    reply: () => ({}),
  };
  let events: VoiceEvents | undefined;
  const session: VoiceSession = {
    sendAudio: () => {},
    setCard: (_note, cards) => {
      if (cards !== undefined) lists.push(cards);
    },
    sendResult: (id, text) => results.set(id, text),
    tellEarlier: () => {},
    close: () => {},
  };
  const calls = new Calls({
    voices: {
      open: async (_setup, given) => {
        events = given;
        return { session, model: { provider: "stand-in", id: "voice" } };
      },
    },
    firstMate: { converse: async () => {}, spokenOnCall: () => {} },
    card: () => undefined,
    cards: () => listed,
    cardActs: host,
    onEvent: () => () => {},
    recordUsage: () => {},
    moveWaitMs: 60_000,
  });
  const moves: CallLive[] = [];
  const started = await calls.start(
    {},
    {
      hear: (live) => void (live.kind === "move" && moves.push(live)),
      onGone: () => {},
      moves: true,
      ids,
    },
  );
  if (!started.started || !events) throw new Error("the call did not start");
  listed = listOf(stack);
  calls.cardsChanged();
  const outcomes: Outcome[] = [];
  for (const [at, { said, fits, quotes }] of presses.entries()) {
    const id = `press-${at}`;
    const before = moves.length;
    events.press?.({
      id,
      move: "cards.go-to",
      ...(said ? { card: said } : {}),
      ...(fits !== undefined ? { fits } : {}),
      ...(quotes !== undefined ? { quotes } : {}),
    });
    const move = moves.slice(before).at(0);
    if (move?.kind === "move") {
      outcomes.push({
        pushed: {
          ...(move.card !== undefined ? { card: move.card } : {}),
          ...(move.cardId !== undefined ? { cardId: move.cardId } : {}),
        },
      });
      calls.moved(started.callId, id, { ran: true, cardId: move.cardId ?? null });
    } else outcomes.push({ ...(results.has(id) ? { result: results.get(id) } : {}) });
  }
  calls.end(started.callId);
  return { outcomes, lists };
}

describe("formal verification: a go-to brings forward only the card the voice named", () => {
  it("pushes the named card or its row's holder, or nothing with the reason, on every stack of three cards", async () => {
    let cases = 0;
    let pushes = 0;
    let refusals = 0;
    for (const stack of stacks())
      for (const ids of [true, false]) {
        const { outcomes, lists } = await run(
          stack,
          ids,
          SAID.map((said) => {
            const id = OPENING[Number(said.trim().slice(1)) - 1];
            return { said, fits: said, quotes: `it = ${id ? TITLES[id] : "none"}` };
          }),
        );
        const where = `${JSON.stringify(stack)}${ids ? "" : " (a surface taking titles)"}`;
        // The opening list named each card by the handle the rule expects.
        const opening = lists[0] ?? "";
        for (const [at, id] of OPENING.entries())
          if (!opening.includes(`c${at + 1} "${TITLES[id]}"`))
            expect(opening, `${where}: opening list`).toContain(`c${at + 1} "${TITLES[id]}"`);
        for (const [at, said] of SAID.entries()) {
          cases += 1;
          const want = expectedOf(stack, said);
          const got = outcomes[at];
          const expected: Outcome = want
            ? { pushed: { card: TITLES[want], ...(ids ? { cardId: want } : {}) } }
            : { result: moveRefusedResult(GO_TO_REFUSALS.noHandle(said.trim())) };
          if (JSON.stringify(got) !== JSON.stringify(expected))
            expect(got, `${where}, said ${JSON.stringify(said)}`).toEqual(expected);
          if (want) pushes += 1;
          else refusals += 1;
        }
      }
    // Every stack of the bound ran, both outcomes were reached.
    expect(cases).toBe(2 * SAID.length * (5 * 8 * 8 + 2 * 7 * 7));
    expect(pushes).toBeGreaterThan(0);
    expect(refusals).toBeGreaterThan(0);
  }, 300_000);

  // The captain's ask: neither voice brings a card forward when none on the list fits, and when
  // two fit it asks first. The voice judges which fit and quotes that card for each thing named, as
  // the captain chose after Gemini 3.8 Live said a card fit that did not; the call checks both.
  it("pushes a card only when the voice says it alone fits and quotes its own words, on every stack of three cards", async () => {
    const presses = (["c1", "c2", "c3"] as const).flatMap((said) =>
      FITS.flatMap((fits) =>
        QUOTES.map((quoted) => ({ said, fits, quotes: quoted.given, quoted })),
      ),
    );
    const reached = { pushed: 0, refused: 0 };
    let cases = 0;
    for (const stack of stacks()) {
      const { outcomes } = await run(stack, true, presses);
      for (const [at, press] of presses.entries()) {
        cases += 1;
        const want = weighedOf(stack, press.said, press.fits, press.quoted);
        const expected: Outcome =
          "card" in want ? { pushed: { card: TITLES[want.card], cardId: want.card } } : want;
        if (JSON.stringify(outcomes[at]) !== JSON.stringify(expected))
          expect(outcomes[at], `${JSON.stringify(stack)}, ${JSON.stringify(press)}`).toEqual(
            expected,
          );
        reached["card" in want ? "pushed" : "refused"] += 1;
      }
    }
    expect(cases).toBe(3 * FITS.length * QUOTES.length * (5 * 8 * 8 + 2 * 7 * 7));
    expect(reached.pushed).toBeGreaterThan(0);
    expect(reached.refused).toBeGreaterThan(0);
  }, 300_000);
});
