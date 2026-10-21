import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function selectCiTier({ eventName, ref, event, requestedTier }) {
  let branch;
  if (eventName === "pull_request") branch = event?.pull_request?.base?.ref;
  else if (eventName === "push" || eventName === "workflow_dispatch") {
    if (typeof ref === "string" && ref.startsWith("refs/heads/")) branch = ref.slice(11);
  }
  const tier = ["dev", "staging", "master"].includes(branch) ? branch : undefined;
  if (!tier) throw new Error("CI requires a dev, staging, or master target branch");
  if (requestedTier !== undefined && requestedTier !== tier) {
    throw new Error("CI tier overrides are not permitted");
  }
  return tier;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const tier = selectCiTier({
    eventName: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    event,
    requestedTier: event.inputs?.qualification ?? event.inputs?.tier,
  });
  appendFileSync(process.env.GITHUB_OUTPUT, `tier=${tier}\n`);
}
