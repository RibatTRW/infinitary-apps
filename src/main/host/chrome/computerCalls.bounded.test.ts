import { decidePageRequest, originKey, reachPair } from "@core/browser/destinations";
import type { HostBrowserOpen } from "@core/host";
import { describe, expect, it, vi } from "vitest";
import { ComputerCalls } from "./computerCalls";

/**
 * Intent: the captain's Allow once for a program on this computer
 * (docs/task-browser.md, "A program on the browser's computer") lets one
 * site reach it, and INF-19331's review found that another site's page that
 * sends a call and closes at once reached it too, since Chrome sends the
 * call on once nobody is left to ask.
 *
 * The rule, for every call Chrome's browser pauses: it goes on when the page
 * that made it was asked about and let on that very call, and otherwise only
 * where the core lets the site Chrome names as its sender go. A service
 * worker's own script and an organization's extension are no page's, and go
 * on to the connection guard. No mark ever leaves the browser.
 *
 * The calls are Chrome 159's own, cut to the fields the host reads.
 */

const ALLOWED = "https://login.example.com";
const OTHER = "https://ads.example.net";
const OPEN_FRAME = "7CA46007D8BF0326ABD7FADB869F32BD";
const CLOSED_FRAME = "4889A9D4D43BE54CBBF0F1FA886684F1";
const EXTENSION_FRAME = "288669E1B0F14D0C8A9F27C4D5E6A7B8";
const UNKNOWN_FRAME = "41D5FC0932AB4E6F8C1D2E3F4A5B6C7D";

/** Each address a page calls, and which senders the core lets there. */
const ADDRESSES = [
  { url: "http://localhost:5173/api", lets: () => true },
  {
    url: "http://127.0.0.1:8769/probe",
    lets: (origin: string | undefined, frame: boolean) => origin === ALLOWED && !frame,
  },
  {
    url: "http://127.0.0.1:1455/auth/callback",
    lets: (origin: string | undefined) => origin === "http://127.0.0.1:1455",
  },
  { url: "http://[::1]:9000/", lets: () => false },
  { url: "http://app.localhost:9000/", lets: () => false },
] as const;
const ORIGINS = [ALLOWED, OTHER, "http://127.0.0.1:1455", "null", undefined] as const;
const MARKS = ["its own", "none", "one used before", "another address's", "a made-up one"] as const;
const FRAMES = [
  { id: OPEN_FRAME, page: true },
  { id: CLOSED_FRAME, page: true },
  { id: UNKNOWN_FRAME, page: false },
  { id: EXTENSION_FRAME, page: false },
] as const;

type Answer = { method: string; headers?: { name: string; value: string }[] };

function calls() {
  const answers: Answer[] = [];
  const send = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    answers.push({ method, headers: params.headers as Answer["headers"] });
    return {} as never;
  });
  const open = {
    allow: (request) =>
      decidePageRequest(
        request,
        new Set(["http://localhost:5173"]),
        new Set(["http://127.0.0.1:1455"]),
        () => false,
        new Set(),
        undefined,
        new Set([reachPair(originKey(new URL(ALLOWED)), "http://127.0.0.1:8769")]),
      ).allowed,
  } as HostBrowserOpen;
  const made = new ComputerCalls({ send }, (frame) => (frame === OPEN_FRAME ? open : undefined));
  made.closed(open, { hasFrame: (frame) => frame === CLOSED_FRAME });
  made.extensions.add(EXTENSION_FRAME);
  /** The mark a page's session puts on a call to `url` that the core let on. */
  const mark = (url: string) => {
    const [header] = made.marking(open).headers?.(url) ?? [];
    if (!header) throw new Error(`no mark for ${url}`);
    return header;
  };
  const paused = (
    url: string,
    headers: Record<string, string>,
    frameId = UNKNOWN_FRAME,
    resourceType = "XHR",
  ): Answer => {
    made.paused({
      requestId: "interception-job-1.0",
      frameId,
      resourceType,
      request: { url, headers },
    });
    const answer = answers.at(-1);
    if (!answer) throw new Error(`no answer for ${url}`);
    return answer;
  };
  return { mark, paused };
}

describe("a call to a program on this computer, at Chrome's browser", () => {
  it("goes on only where its page was let on, or where the core lets the site Chrome names", () => {
    const wrong: string[] = [];
    let ran = 0;
    for (const { url, lets } of ADDRESSES) {
      for (const origin of ORIGINS) {
        for (const marked of MARKS) {
          for (const { id, page } of FRAMES) {
            for (const frame of [false, true]) {
              for (const script of [false, true]) {
                const { mark, paused } = calls();
                const { name, value } = mark(marked === "another address's" ? `${url}?other` : url);
                if (marked === "one used before") paused(url, { [name]: value });
                const answer = paused(
                  url,
                  {
                    Accept: "*/*",
                    ...(origin ? { Origin: origin } : {}),
                    ...(script ? { "Service-Worker": "script" } : {}),
                    ...(marked === "none"
                      ? {}
                      : { [name]: marked === "a made-up one" ? "0".repeat(32) : value }),
                  },
                  id,
                  frame ? "Document" : "XHR",
                );
                const goes =
                  marked === "its own" ||
                  id === EXTENSION_FRAME ||
                  (script && !origin) ||
                  (page && lets(origin, frame));
                const heard = answer.headers?.some((header) => header.name === name);
                ran += 1;
                if (
                  answer.method !== (goes ? "Fetch.continueRequest" : "Fetch.failRequest") ||
                  heard
                ) {
                  wrong.push(
                    `${url} from ${origin ?? "no origin"} with ${marked} mark, frame ${id}, ${frame ? "a document" : "a call"}${script ? ", a worker's script" : ""}: ${answer.method}${heard ? " with its mark" : ""}`,
                  );
                }
              }
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(ran).toBe(2_000);
  });

  it("sends a marked call on with every header the page's session gave it but the mark, leaving its referrer to Chrome", () => {
    const { mark, paused } = calls();
    const url = "http://127.0.0.1:8769/probe";
    const { name, value } = mark(url);
    expect(
      paused(url, {
        Accept: "*/*",
        Referer: `${ALLOWED}/signin?state=9f2c`,
        "Content-Type": "application/json",
        [name]: value,
      }),
    ).toEqual({
      method: "Fetch.continueRequest",
      headers: [
        { name: "Accept", value: "*/*" },
        { name: "Content-Type", value: "application/json" },
      ],
    });
  });

  it("leaves a call to another site whose address only names this computer as Chrome made it", () => {
    const { paused } = calls();
    expect(paused(`${OTHER}/?from=http://localhost:5173`, { Accept: "*/*" })).toEqual({
      method: "Fetch.continueRequest",
      headers: undefined,
    });
  });
});
