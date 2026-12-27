import { Script } from "node:vm";
import { PrivateDetailFinder } from "@shared/privateDetails";
import { describe, expect, it } from "vitest";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { detailsIn, hideIn } from "./privateDetails";

/**
 * The ask: "The Share panel lists and hides a value that follows a sensitive name, such as API_KEY=VALUE, token: VALUE
 * or --api-key VALUE, before a card's link is created". A name can stand before ordinary words, so the author can show
 * such a value again, which they never can a key in a known format.
 */

const MARK = "•••••";
const finder = new PrivateDetailFinder([]);

/** `text` as a shared copy reads it, and what the panel lists for it. */
function shared(text: string, code = false) {
  const listed = detailsIn(finder, [{ text, code }], new Set());
  const all = new Set(listed.map(({ id }) => id));
  return {
    copy: hideIn(finder, text, new Set(), [], code),
    listed: listed.map(({ kind, text }) => [kind, text]),
    shown: hideIn(finder, text, all, [], code),
  };
}

function generator(seed: number) {
  const next = seededRandom(seed);
  const pick = <T>(items: readonly T[]): T => pickFrom(next, items);
  const LETTERS = [..."ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"];
  const INNER = [...LETTERS, ..."0123456789+=~._!%^*"];
  /** A made-up value: letters at both ends and a digit inside, as no common word has. */
  const value = (extra: readonly string[] = []) =>
    `${pick(LETTERS)}${Array.from({ length: 4 + Math.floor(next() * 30) }, () => pick([...INNER, ...extra])).join("")}7${pick(LETTERS)}`;
  return { next, pick, value };
}

const NAMES = ["API_KEY", "PRINTER_API_KEY", "token", "clientSecret", "db.password", "Password"];
const PLAIN_NAMES = ["PORT", "path", "author", "keyboard", "tokens", "Queue"];

/**
 * Formal verification, property test. The rule: a value that follows a sensitive name in any of the listed forms is
 * hidden whole in a shared card, its name and every other character stay readable, the panel lists it once, and
 * showing it gives the card back as it was. The same words after a name that says no secret stay readable.
 */
describe("a value after a sensitive name in a shared card", () => {
  const SEED = 19519;
  const CASES = 4000;
  type Form = { holds: "word" | "words"; write: (name: string, value: string) => string };
  const flag = (name: string) => `--${name}`;
  const FORMS: Form[] = [
    { holds: "word", write: (name, value) => `export ${name}=${value}` },
    { holds: "word", write: (name, value) => `run ${name}=${value} --port 631` },
    { holds: "words", write: (name, value) => `${name}="${value}" npm start` },
    { holds: "words", write: (name, value) => `${name} = '${value}'` },
    { holds: "word", write: (name, value) => `${name}: ${value}` },
    { holds: "words", write: (name, value) => `{"port":631,"${name}":"${value}","on":true}` },
    { holds: "word", write: (name, value) => `srv ${flag(name)} ${value} --port 631` },
    { holds: "words", write: (name, value) => `srv ${flag(name)} "${value}" -v` },
    { holds: "words", write: (name, value) => `["-y","${flag(name)}","${value}","--port"]` },
    { holds: "word", write: (name, value) => `- ${flag(name)}\n- ${value}\n- --port` },
    { holds: "word", write: (name, value) => `setenv ${name} ${value}` },
  ];
  const AROUND = ["The printer answered.", "queue = front-office", "東京 3.5", "", "Keep it?"];

  it(`is hidden whole and can be shown again, for ${CASES} texts, seed ${SEED}`, () => {
    const { next, pick, value } = generator(SEED);
    for (let round = 0; round < CASES; round++) {
      const form = pick(FORMS);
      const secret = value(form.holds === "words" ? [" ", ","] : []);
      const sensitive = next() < 0.8;
      const name = pick(sensitive ? NAMES : PLAIN_NAMES);
      const [before, after] = [pick(AROUND), pick(AROUND)];
      const written = (word: string) => `${before}\n${form.write(name, word)}\n${after}`;
      const read = shared(written(secret));
      const said = JSON.stringify(written(secret));
      expect(read.copy, said).toBe(written(sensitive ? MARK : secret));
      expect(read.listed, said).toEqual(sensitive ? [["key", secret]] : []);
      expect(read.shown, said).toBe(written(secret));
    }
  });
});

describe("words a named value holds or stands beside", () => {
  // Sentences and stand-ins as the crew's own cards hold them.
  it.each([
    "In the same session: the three commands started at the same moment.",
    "Session: 54 of 54 passed, and nothing else changed.",
    "Pass the header x-goog-api-key: $GEMINI_API_KEY to it.",
    "Run it with --token <token> or API_KEY=$API_KEY.",
    "It sends a bearer token in a bearer header.",
    "The token expired and the password changed.",
  ])("leaves a sentence and a stand-in readable: %s", (text) => {
    expect(shared(text)).toEqual({ copy: text, listed: [], shown: text });
  });

  it("never shows the part in a known format", () => {
    // Made up, in the form a provider's key takes.
    const key = "sk-ant-made0up0000";
    expect(shared(`API_KEY=${key}`)).toEqual({
      copy: `API_KEY=${MARK}`,
      listed: [["key", undefined]],
      shown: `API_KEY=${MARK}`,
    });
    expect(shared(`Cookie: a=1; b=${key}`)).toEqual({
      copy: `Cookie: ${MARK}`,
      listed: [["key", `a=1; b=${MARK}`]],
      shown: `Cookie: a=1; b=${MARK}`,
    });
  });

  it("calls a whole path or email after a name what it is, and an address's password a password", () => {
    expect(shared("password: ~/shop/pass.txt").listed).toEqual([["path", "~/shop/pass.txt"]]);
    expect(shared("token: sam@example.com").listed).toEqual([["email", "sam@example.com"]]);
    const address = "postgres://app:plum%harbor!4471@db.example:5432/x";
    expect(shared(address)).toMatchObject({
      copy: `postgres://app:${MARK}:5432/x`,
      listed: [["key", "plum%harbor!4471@db.example"]],
    });
  });
});

/**
 * Formal verification, property test. The rule: a value after a sensitive name in a card's own script is hidden where
 * a string or a comment holds it, and the script still reads as a script, whatever stands around the name.
 */
describe("a value after a sensitive name in a card's script", () => {
  const SEED = 19520;
  const CASES = 3000;

  it(`is hidden and the script still parses, for ${CASES} scripts, seed ${SEED}`, () => {
    const { pick, value } = generator(SEED);
    /** A statement, and how the copy reads it. */
    const statement = (secret: string): [string, string] => {
      const name = pick(["apiKey", "token", "password", "clientSecret"]);
      const quote = pick(['"', "'", "`"]);
      const hides = (write: (word: string) => string): [string, string] => [
        write(secret),
        write(MARK),
      ];
      const stays = (text: string): [string, string] => [text, text];
      return pick([
        () => hides((word) => `const o = { ${name}: "${word}", port: 631 };`),
        () => hides((word) => `let ${name} = '${word}';`),
        () => hides((word) => `run(${quote}srv --token ${word} --port 631${quote});`),
        () => hides((word) => `show(${quote}${name}: ${word}${quote});`),
        () => hides((word) => `show("<b>${name}: ${word}</b>" + port);`),
        () => hides((word) => `f(); // ${name}=${word}`),
        () => hides((word) => `/* ${name}: ${word}*/ f();`),
        () => stays(`const o = { ${name}: read("field"), rows: [1, 2] };`),
        () => stays(`let ${name} = null; if (${name}) { f(${name}); }`),
        () => stays(`show('${name}: ' + a + ' and ' + b);`),
        () => stays(`const o = { ${name}: { title: "Sign in", at: 0 } };`),
        () => stays(`show(\`${name}: \${count} of 3\`);`),
      ])();
    };
    for (let round = 0; round < CASES; round++) {
      const statements = Array.from({ length: pick([1, 2, 3]) }, () => {
        const [text, copy] = statement(value());
        return { text: `{ ${text}\n}`, copy: `{ ${copy}\n}` };
      });
      const text = statements.map((each) => each.text).join("\n");
      const { copy } = shared(text, true);
      expect(copy, text).toBe(statements.map((each) => each.copy).join("\n"));
      expect(() => new Script(copy), copy).not.toThrow();
    }
  });
});
