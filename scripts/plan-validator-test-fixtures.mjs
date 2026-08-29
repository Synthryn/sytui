import { CANONICAL_FINDING_ROWS, CANONICAL_TASK_IDS } from "./plan-validator.mjs";

export function task(id, status = "Pending", dependencies = []) {
  const dependencyText = dependencies.length === 0 ? "None" : dependencies.join(", ");
  return `### [${id}] Fixture task\n\n- **Status:** ${status}\n- **Depends on:** ${dependencyText}\n- **Owner:** fixture\n`;
}

export function fixturePlan(tasks, suffix = "") {
  return `${tasks.join("\n")}\n${suffix}`;
}

export function canonicalDispositionTable() {
  return [
    "| Findings | Final disposition | Owning tasks |",
    "| --- | --- | --- |",
    ...CANONICAL_FINDING_ROWS.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

export function releasePlan(overrides = new Map()) {
  const tasks = CANONICAL_TASK_IDS.map((id) => {
    const taskStatus = overrides.get(id) ?? "Complete";
    return task(id, taskStatus);
  });
  return fixturePlan(tasks, canonicalDispositionTable());
}

export function nestedInline(value, wrapper, depth = 12) {
  let nested = value;
  for (let index = 0; index < depth; index += 1) nested = wrapper(nested);
  return nested;
}
