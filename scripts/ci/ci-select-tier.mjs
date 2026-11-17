// Maps the workflow event to the fixed branch tier and writes it to GITHUB_OUTPUT.
// Overrides are refused; a master pull request additionally asks the staging proof
// whether qualification can be reused.
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TIERS = new Set(["dev", "staging", "master"]);

export function selectTier(env) {
  let tier;
  if (env.EVENT_NAME === "pull_request") tier = env.BASE_REF;
  else if (env.EVENT_NAME === "push" || env.EVENT_NAME === "workflow_dispatch") {
    if (!env.SELECTED_REF?.startsWith("refs/heads/")) throw new Error("CI requires a branch ref");
    tier = env.SELECTED_REF.slice("refs/heads/".length);
  } else throw new Error("Unsupported CI event");
  if (!TIERS.has(tier)) throw new Error("CI requires a dev, staging, or master target branch");
  for (const requested of [env.REQUESTED_TIER, env.REQUESTED_QUALIFICATION]) {
    if (requested && requested !== tier) throw new Error("CI tier overrides are not permitted");
  }
  return tier;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let tier;
  try {
    tier = selectTier(process.env);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `tier=${tier}\nqualification=full\n`);
  if (process.env.EVENT_NAME === "pull_request" && tier === "master") {
    const proof = fileURLToPath(new URL("ci-staging-proof.mjs", import.meta.url));
    spawnSync(process.execPath, [proof], { stdio: "inherit" });
  }
}
