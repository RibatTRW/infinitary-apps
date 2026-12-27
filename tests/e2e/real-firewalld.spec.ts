import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, globSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

/** What real firewalld answers the Linux firewall look, on this throwaway machine; for one finding's record. */
test("real firewalld", async () => {
  test.setTimeout(600_000);
  // It installs a firewall and accounts, so it runs only on a machine GitHub throws away.
  expect(process.env.RUNNER_ENVIRONMENT).toBe("github-hosted");
  const evidence = test.info().outputPath("evidence");
  mkdirSync(evidence, { recursive: true });
  const from = "tests/e2e/real-firewalld";
  const work = "/tmp/real-firewalld";
  cpSync(from, work, { recursive: true });
  copyFileSync(process.execPath, join(work, "node"));
  const esbuild = globSync("node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild").sort().at(-1) ?? "";
  const bundle = (name: string) =>
    execFileSync(esbuild, [`${from}/look.ts`, "--bundle", "--platform=node", "--format=cjs", `--outfile=${join(work, name)}`, "--tsconfig=tsconfig.json", `--alias:@shared=${process.cwd()}/src/shared`, "--log-level=error"], { stdio: "inherit" });
  bundle("look.cjs");
  execFileSync("git", ["apply", `${from}/polkit-guard.patch`]);
  try {
    bundle("look-guard.cjs");
  } finally {
    execFileSync("git", ["apply", "-R", `${from}/polkit-guard.patch`]);
  }
  const ran = spawnSync("sudo", ["bash", join(work, "run.sh"), work], { encoding: "utf8", timeout: 500_000, maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(evidence, "real-firewalld.txt"), `${ran.stdout}\n${ran.stderr}`);
  expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
});
