import type { CardPlace, CardPlaces, OwnCardPlace } from "@shared/cardPlace";
import type { Card } from "@shared/cards";
import {
  type CardsListEntry,
  cardsListLine,
  cardsListText,
  GO_TO_REFUSALS,
  moveRefusedResult,
} from "../prompts/liveVoiceCall";

/**
 * The cards a call's voice can bring up (docs/live-voice/cards-list.md):
 * every open card and every row of an automation card, as the home's one
 * place reader (`inf:cards:places`) places them, with each card's task.
 * A closed or ended card is not one of them.
 */
export type CallCard = {
  id: string;
  title: string;
  /** Its task's title. */
  task?: string;
  /** Its task's key, such as INF-16330. */
  key?: string;
  place: CardPlace;
};

/** The card a go-to brings forward: its id and exact title, as the window and phones find it. */
export type GoToCard = { id: string; title: string };

function placeOf(place: OwnCardPlace): Exclude<CardsListEntry["place"], { inside: string }> {
  if (place.place !== "waiting") return place.place;
  return place.wait.for === "merge"
    ? "waiting-merge"
    : place.wait.for === "answer"
      ? "waiting-answer"
      : "waiting-turn";
}

/**
 * One call's handles: each card gets the next `c<N>` the first time the list
 * names it and keeps it for the whole call, so a handle the voice heard
 * earlier never comes to name another card, even once its card closed.
 */
export class CallCardHandles {
  private readonly byId = new Map<string, string>();
  private readonly byHandle = new Map<string, string>();

  of(id: string): string {
    const known = this.byId.get(id);
    if (known) return known;
    const handle = `c${this.byId.size + 1}`;
    this.byId.set(id, handle);
    this.byHandle.set(handle, id);
    return handle;
  }

  /** The card id a handle names, whatever its case and spacing; none for a handle never given. */
  card(handle: string): string | undefined {
    return this.byHandle.get(handle.trim().toLowerCase());
  }

  /** The handle a card already has, without giving it one. */
  has(id: string): string | undefined {
    return this.byId.get(id);
  }
}

/** An open card: a listed card and where it stands, with no ended card among them. */
type ListedCard = CallCard & { place: Exclude<CardPlace, { place: "ended" }> };

/** The cards a go-to may name: open ones only, so an ended card the stack still draws is left out. */
export function listedCards(cards: readonly CallCard[]): ListedCard[] {
  return cards.flatMap((card) => {
    const place = card.place;
    return place.place === "ended" ? [] : [{ ...card, place }];
  });
}

/** The cards list as the voice reads it, giving each card its handle. */
export function callCardsText(cards: readonly CallCard[], handles: CallCardHandles): string {
  const listed = listedCards(cards);
  // Every card's handle comes before any row names its holder's.
  for (const card of listed) handles.of(card.id);
  return cardsListText(listed.map((card) => entryOf(card, handles)));
}

function entryOf(card: ListedCard, handles: CallCardHandles): CardsListEntry {
  const place = card.place;
  const task = card.task && card.task.trim() !== card.title.trim() ? card.task : undefined;
  return {
    handle: handles.of(card.id),
    title: card.title,
    ...(task ? { task } : {}),
    ...(card.key ? { key: card.key } : {}),
    place: place.place === "inside" ? { inside: handles.of(place.holder) } : placeOf(place),
  };
}

/**
 * The card a go-to naming `handle` brings forward: the open card the handle
 * names, or for a row the automation card that draws it, since the views
 * draw a row only inside that card. Undefined when the handle names no card
 * open now, so nothing moves.
 */
export function goToCard(
  cards: readonly CallCard[],
  handles: CallCardHandles,
  handle: string,
): GoToCard | undefined {
  const id = handles.card(handle);
  if (id === undefined) return undefined;
  const listed = listedCards(cards);
  const named = listed.find((card) => card.id === id);
  const place = named?.place;
  const brought =
    place?.place === "inside" ? listed.find((card) => card.id === place.holder) : named;
  return brought ? { id: brought.id, title: brought.title } : undefined;
}

/** What a go-to comes to: the card to bring forward, or what the voice hears when nothing moves. */
export type GoToRun = { card: GoToCard } | { refused: string };

const NONE = /^(none|nothing|no|n\/a|null)?\.?$/i;

/**
 * A go-to as the voice pressed it. It judges, in typed arguments, which open
 * cards the captain's words fit (`fits`) and, for each thing those words name,
 * which words of the card's own line on the list say it (`quotes`). A card
 * comes forward only when it is the one that fits, no thing is quoted as none
 * and every quote is on its line. The instructions alone did not hold: Gemini
 * 4 Live brought up the nearest card for all four replayed asks that two cards
 * or none fit. Asked only what the card was not about, Gemini 3.8 Live said
 * "nothing" of a card about something else, so it must show the words instead.
 * No code here reads what the captain said, so a voice that leaves a thing out
 * or quotes words that say something else still moves the card. Rows of one
 * automation card count once, since that card comes forward for each of them.
 */
export function weighGoTo(
  cards: readonly CallCard[],
  handles: CallCardHandles,
  press: { card?: string; fits?: string; quotes?: string },
): GoToRun {
  const said = (press.card ?? "").trim();
  const named = goToCard(cards, handles, said);
  const own = listedCards(cards).find((card) => card.id === handles.card(said));
  if (!named || !own)
    return { refused: moveRefusedResult(GO_TO_REFUSALS.noHandle(said.slice(0, 40))) };
  if (press.fits === undefined) return { refused: GO_TO_REFUSALS.notWeighed };
  const fits = press.fits.trim();
  if (NONE.test(fits)) return { refused: GO_TO_REFUSALS.noneFits(own.title) };
  const brought = new Map([[named.id, own.title]]);
  for (const handle of handlesIn(cards, handles, fits)) {
    const card = goToCard(cards, handles, handle);
    if (card && !brought.has(card.id))
      brought.set(card.id, titleOf(cards, handles, handle) ?? card.title);
  }
  if (brought.size > 1) return { refused: GO_TO_REFUSALS.severalFit([...brought.values()]) };
  const line = cardsListLine(entryOf(own, handles));
  const quotes = quotesIn(press.quotes ?? "");
  if (!quotes) return { refused: GO_TO_REFUSALS.quotesUnsaid(line) };
  if (quotes.some((quote) => NONE.test(quote)))
    return { refused: GO_TO_REFUSALS.noneFits(own.title) };
  const absent = quotes.find((quote) => !holdsWords(line, quote));
  if (absent !== undefined) return { refused: GO_TO_REFUSALS.notQuoted(absent.slice(0, 80), line) };
  return { card: named };
}

/** The words after each `=` of `thing = words | thing = words`; none when any part is not of that shape. */
function quotesIn(quotes: string): string[] | undefined {
  const pairs = quotes
    .split("|")
    .filter((pair) => pair.trim())
    .map((pair) => pair.match(/^[^=]*[^=\s][^=]*=(.*)$/s)?.[1]?.trim());
  return pairs.length > 0 && pairs.every((quote) => quote !== undefined) ? pairs : undefined;
}

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** Whether `line` holds the words of `quote` in a row, whatever their case and punctuation, which voices copy loosely. */
function holdsWords(line: string, quote: string): boolean {
  const words = wordsOf(quote);
  return words.length > 0 && ` ${wordsOf(line).join(" ")} `.includes(` ${words.join(" ")} `);
}

/**
 * The handles `fits` names, in its order: written as handles, or as cards'
 * whole titles, which Gemini 3.8 Live gives instead. Each title found is
 * blanked, longest first, so no word or shorter title inside it counts again.
 */
function handlesIn(cards: readonly CallCard[], handles: CallCardHandles, fits: string): string[] {
  const found: { at: number; handle: string }[] = [];
  let left = fits;
  for (const { id, title } of listedCards(cards).sort((a, b) => b.title.length - a.title.length)) {
    const handle = handles.has(id);
    const at = title && handle ? left.indexOf(title) : -1;
    if (!handle || at < 0) continue;
    found.push({ at, handle });
    left = left.slice(0, at) + " ".repeat(title.length) + left.slice(at + title.length);
  }
  for (const word of left.matchAll(/[^|,\s]+/g)) found.push({ at: word.index, handle: word[0] });
  return found.sort((a, b) => a.at - b.at).map((one) => one.handle);
}

/** The title a handle's own card has, a row's rather than its automation card's. */
function titleOf(
  cards: readonly CallCard[],
  handles: CallCardHandles,
  handle: string,
): string | undefined {
  const id = handles.card(handle);
  return listedCards(cards).find((card) => card.id === id)?.title;
}

/**
 * The home's cards for a call: each open card and row where the home's one
 * place reader places it (`CardService.places`), with its task's title and key.
 */
export function homeCallCards(input: {
  places(): CardPlaces;
  card(cardId: string): Card | undefined;
  task(taskId: string): { title: string; key: string } | undefined;
}): () => CallCard[] {
  return () => {
    const { places, rows } = input.places();
    const rowById = new Map(rows.map((row) => [row.id, row]));
    return places.flatMap(({ id, place }) => {
      if (place.place === "ended") return [];
      const card = rowById.get(id) ?? input.card(id);
      if (!card) return [];
      const task = card.taskId ? input.task(card.taskId) : undefined;
      return [
        {
          id,
          title: card.title,
          ...(task?.title ? { task: task.title } : {}),
          ...(task?.key ? { key: task.key } : {}),
          place,
        },
      ];
    });
  };
}
