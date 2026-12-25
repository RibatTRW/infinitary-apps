import Database from "better-sqlite3";
import { attachTaskSearch, hasTaskSearchIndex, TaskSearchIndex } from "../storage/taskSearchIndex";
import type { RecordChild, RecordParent } from "./protocol";
import { RecordReadEngine } from "./recordEngine";

/** The same bundled entry runs as an Electron utility process or a Node child in proof. */
const electronPort = (
  process as unknown as {
    parentPort?: {
      postMessage(message: unknown): void;
      on(event: "message", listener: (event: { data: RecordParent }) => void): void;
    };
  }
).parentPort;
const send = (message: RecordChild) =>
  electronPort ? electronPort.postMessage(message) : process.send?.(message);
let engine: RecordReadEngine;
/**
 * The word index on a connection of its own, which reads the record and writes
 * the index's file alone. Without it the other reads still answer, and a
 * search finds tasks by key, title and goal. The record is there already, and
 * `fileMustExist` would refuse to make a missing index file too, since an
 * attached file opens as its connection did.
 */
function wordIndex(path: string): TaskSearchIndex | undefined {
  try {
    const writer = new Database(path);
    return hasTaskSearchIndex(writer) ? new TaskSearchIndex(writer) : undefined;
  } catch (error) {
    // i18n-exempt: a developer log line
    console.warn(`[tasks] the word index could not be opened: ${String(error)}`);
    return undefined;
  }
}
function receive(message: RecordParent): void {
  if (message.type === "open") {
    try {
      const db = new Database(message.path, { readonly: true, fileMustExist: true });
      // The writer opens first of the two on the index's file: it makes the
      // file, which a read-only connection can only attach as it stands.
      const index = wordIndex(message.path);
      if (index) attachTaskSearch(db);
      db.pragma("query_only = ON");
      engine = new RecordReadEngine(db, index);
      send({ type: "ready" });
    } catch (error) {
      send({ type: "failed", message: String(error) });
    }
    return;
  }
  for (const answer of engine.batch(message.reads)) send(answer);
}
if (electronPort) electronPort.on("message", (event) => receive(event.data));
else process.on("message", (message) => receive(message as RecordParent));
