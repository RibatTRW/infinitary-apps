import type { BatchMember } from "@shared/batches";
import { git } from "../workspace/git";
import { commit, outsideMerge } from "./combine";

/**
 * `members`' commits written again in order on `onto`, each keeping the files it holds: `onto`
 * holds the files they stood on before, as the default branch does once the batch beneath them
 * merged, or a member's story words changed. No change is merged again.
 */
export async function recommitted(input: {
  repoDir: string;
  onto: string;
  members: readonly BatchMember[];
  /** The commits' date (epoch ms). */
  at: number;
  /** The ref that keeps the last one. */
  keep: string;
}): Promise<BatchMember[]> {
  const { repoDir, at } = input;
  let head = input.onto;
  const written: BatchMember[] = [];
  for (const member of input.members) {
    const tree = `${member.commit}^{tree}`;
    head =
      member.fork !== undefined
        ? await outsideMerge(repoDir, tree, head, member, at)
        : await commit(repoDir, tree, head, member, at, member.credit);
    written.push({ ...member, commit: head });
  }
  await git(repoDir, ["update-ref", input.keep, head]);
  return written;
}

/** Whether two versions this clone holds have the same files. */
export async function sameFiles(repoDir: string, first: string, second: string): Promise<boolean> {
  const [one, other] = (
    await git(repoDir, ["rev-parse", `${first}^{tree}`, `${second}^{tree}`])
  ).split("\n");
  return one === other;
}
