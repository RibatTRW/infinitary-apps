import { rmSync } from "node:fs";

/**
 * Deletes a path, and a folder with what it holds, before the caller goes on;
 * a path that is not there is no failure. For a start or a move that must not
 * read what it deletes; any other caller deletes without waiting.
 */
export function removeNow(path: string): void {
  rmSync(path, { recursive: true, force: true });
}
