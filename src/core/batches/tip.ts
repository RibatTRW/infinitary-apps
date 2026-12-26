import {
  type BatchChange,
  type BatchMember,
  type BatchRecord,
  batchMemberSchema,
} from "@shared/batches";
import { z } from "zod";
import { git } from "../workspace/git";
import { type Combined, contains, readable } from "./combine";
import { carriedTrees, recommitted, sameFiles } from "./recommitted";

/**
 * The waiting batch's tip (docs/forge.md, "The waiting batch's tip"): `onto`, the open batch's
 * version or the default branch's, and the approved waiting changes combined on it so far, each
 * at its own commit. It is never written to: each step makes a new one, so a reader holding one
 * across a wait tells by identity whether the tip moved.
 */
export type WaitingTip = { readonly onto: string; readonly members: readonly TipMember[] };

/** A change on the tip, with what it was tried as (`triedKey`), so one that moved is seen. */
export type TipMember = { readonly key: string; readonly member: BatchMember };

/** Why a waiting change is not on the tip, as the try that said so read it. */
export type Verdict = {
  /** The change as it was tried (`triedKey`). */
  key: string;
  /** What the answer rests on beside the change; any other reading tries it again. */
  on: string;
  /** Absent for a change waiting for the one it is built on. */
  left?: Combined["leftOut"][number];
  /** An outside pull request that clashes with the branch work goes into. */
  clashesBranch?: true;
  /** Its crewmate was told, or cannot be: nothing more is owed until it is tried again. */
  answered?: "told" | "unpublished";
};

/** Where this clone keeps a project's tip, for the next start of the app. */
const TIP_REF = "refs/infinitary/practice/tip";
/** Keeps the tip's commits from git's cleanup. */
export const TIP_HEAD_REF = "refs/infinitary/practice/head";

const keptTipSchema = z.object({
  onto: z.string(),
  members: z.array(z.object({ key: z.string(), member: batchMemberSchema })),
});

export const membersOf = (tip: WaitingTip): BatchMember[] => tip.members.map((on) => on.member);
export const tipHead = (tip: WaitingTip): string => tip.members.at(-1)?.member.commit ?? tip.onto;

/**
 * What a try of `change` reads of it, so a change that moved is tried again: its version, where
 * it goes and what it builds on. The change it is built on counts by version, whether that one is
 * in line, in the open batch or merged, so a batch merging moves none of those behind it. Its
 * `onBatch` is left out: a pass may mark it after the try read the same from the branch.
 */
export function triedKey(
  record: BatchRecord,
  change: BatchChange,
  merged: (taskId: string) => string | undefined,
): string {
  const { taskId, head, branch, base, after, heldBase, fork, number, admission } = change;
  const parent = after
    ? ([...(record.open?.members ?? []), ...record.line].find((entry) => entry.taskId === after)
        ?.head ?? merged(after))
    : undefined;
  const ways = fork === undefined ? undefined : record.ways?.merge;
  return JSON.stringify([
    ...[taskId, head, branch, base, after, parent, heldBase],
    ...[fork, number, ways, admission],
  ]);
}

const wordsOf = ({ title, squashSubject, body }: BatchChange) =>
  JSON.stringify([title, squashSubject, body]);

/** A change on the tip as the line names it now, with what its combine wrote. */
function refreshed({ member }: TipMember, entry: BatchChange): BatchMember {
  const { onBatch: _marked, fix: _fix, ...now } = entry;
  const { commit, credit, generatedKept, appliedParent, onBatch } = member;
  return {
    ...now,
    commit,
    ...(onBatch ? { onBatch } : {}),
    ...(credit ? { credit } : {}),
    ...(generatedKept ? { generatedKept } : {}),
    ...(appliedParent ? { appliedParent } : {}),
  };
}

/**
 * `tip` as far as it still stands: up to the first change that left, moved or lost its approval,
 * since every commit after that one carries its work. The same object where all of it stands.
 */
export function standingTip(
  tip: WaitingTip,
  /** The approved waiting changes, each with its key now. */
  waiting: ReadonlyMap<string, { change: BatchChange; key: string }>,
  /** Whether a stacked change on the tip still goes behind the ones before it. */
  stackStands: (members: readonly BatchMember[]) => boolean,
): WaitingTip {
  const moved = tip.members.findIndex(({ key, member }, index) => {
    const now = waiting.get(member.taskId);
    if (now?.key !== key) return true;
    const mark = now.change.onBatch;
    if (mark && member.onBatch && mark.head !== member.onBatch.head) return true;
    return member.appliedParent !== undefined && !stackStands(membersOf(tip).slice(0, index + 1));
  });
  return moved < 0 ? tip : { onto: tip.onto, members: tip.members.slice(0, moved) };
}

/**
 * `tip` standing on `onto`, and whether what lies beneath its changes reads otherwise now, so one
 * that clashed may fit. A batch that formed from the tip holds its first changes, so the rest stand
 * on it as they are, and one that merged alone left the default branch with the same files. Any
 * other move carries the changes over in one git process, up to the first that no longer goes
 * along: that one and those behind it are tried again. Undefined where git misses the old version.
 */
export async function movedOnto(
  repoDir: string,
  tip: WaitingTip,
  onto: string,
  at: number,
): Promise<{ tip: WaitingTip; changed: boolean } | undefined> {
  if (tip.onto === onto) return { tip, changed: false };
  const formed = tip.members.findIndex(({ member }) => member.commit === onto);
  if (formed >= 0) return { tip: { onto, members: tip.members.slice(formed + 1) }, changed: false };
  if (!(await readable(repoDir, tip.onto))) return undefined;
  const same = await sameFiles(repoDir, tip.onto, onto);
  if (!tip.members.length) return { tip: { onto, members: [] }, changed: !same };
  if (same) return { tip: await again(repoDir, { ...tip, onto }, 0, at), changed: false };
  // One built on another change's version is carried only onto a branch that moved forward: a
  // batch that lost a change may have lost the one it holds, which only its own try reads.
  const ahead = await contains(repoDir, onto, tip.onto);
  const leaning = tip.members.findIndex(
    ({ member }) => member.onBatch ?? member.after ?? member.base ?? member.heldBase,
  );
  const carried = ahead || leaning < 0 ? tip.members : tip.members.slice(0, leaning);
  const trees = await carriedTrees(
    repoDir,
    tip.onto,
    onto,
    carried.map(({ member }) => member.commit),
  );
  const members = carried.slice(0, trees.length);
  if (!members.length) return { tip: { onto, members }, changed: true };
  return { tip: await again(repoDir, { onto, members }, 0, at, trees), changed: true };
}

/** `tip` with each change's commit carrying the story words the line holds now. */
export async function reworded(
  repoDir: string,
  tip: WaitingTip,
  waiting: ReadonlyMap<string, { change: BatchChange }>,
  at: number,
): Promise<WaitingTip> {
  let first = -1;
  const members = tip.members.map((on, index) => {
    const change = waiting.get(on.member.taskId)?.change;
    if (!change) return on;
    if (first < 0 && wordsOf(change) !== wordsOf(on.member)) first = index;
    return { key: on.key, member: refreshed(on, change) };
  });
  return first < 0 ? tip : again(repoDir, { onto: tip.onto, members }, first, at);
}

/** `tip`'s members as the line names them now, for a batch to carry. */
export function named(
  tip: WaitingTip,
  waiting: ReadonlyMap<string, { change: BatchChange }>,
): BatchMember[] {
  return tip.members.map((on) => {
    const change = waiting.get(on.member.taskId)?.change;
    return change ? refreshed(on, change) : on.member;
  });
}

async function again(
  repoDir: string,
  tip: WaitingTip,
  from: number,
  at: number,
  trees?: readonly string[],
): Promise<WaitingTip> {
  const before = tip.members.slice(0, from);
  const written = await recommitted({
    repoDir,
    onto: before.at(-1)?.member.commit ?? tip.onto,
    members: membersOf(tip).slice(from),
    ...(trees ? { trees } : {}),
    at,
    keep: TIP_HEAD_REF,
  });
  const after = written.map((member, index) => ({
    key: (tip.members[from + index] as TipMember).key,
    member,
  }));
  return { onto: tip.onto, members: [...before, ...after] };
}

/** Keeps `tip` in the project's clone, so a restart tries none of its changes again. */
export async function keepTip(repoDir: string, tip: WaitingTip): Promise<void> {
  const written = await git(repoDir, ["hash-object", "-w", "--stdin"], {
    input: JSON.stringify(tip),
  });
  await git(repoDir, ["update-ref", TIP_REF, written]);
  await git(repoDir, ["update-ref", TIP_HEAD_REF, tipHead(tip)]);
}

/** The tip this clone kept; undefined with none, or one this build or git cannot read. */
export async function keptTip(repoDir: string): Promise<WaitingTip | undefined> {
  const text = await git(repoDir, ["cat-file", "blob", TIP_REF]).catch(() => undefined);
  if (text === undefined) return undefined;
  let kept: unknown;
  try {
    kept = JSON.parse(text);
  } catch {
    return undefined;
  }
  const tip = keptTipSchema.safeParse(kept);
  if (!tip.success || !(await readable(repoDir, tipHead(tip.data)))) return undefined;
  return tip.data;
}
