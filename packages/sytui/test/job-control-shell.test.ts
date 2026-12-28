import { describe, expect, it } from "vitest";
import { hasJobControlShell } from "../src/job-control-shell.ts";

type Row = readonly [pid: string, parent: string, group: string, session: string];

function table(...rows: readonly Row[]): Parameters<typeof hasJobControlShell>[0] {
  const entries = new Map(
    rows.map(([pid, parent, group, session]) => [pid, { parent, group, session }]),
  );
  return (pid) => entries.get(pid);
}

describe("a shell to continue a suspended app", () => {
  it("is found above the wrappers that share the app's group", () => {
    const processes = table(
      ["30", "20", "20", "s"],
      ["20", "10", "20", "s"],
      ["10", "1", "10", "s"],
    );
    expect(hasJobControlShell(processes, "30")).toBe(true);
  });

  it("is missing when the app is the terminal's own command", () => {
    const processes = table(["30", "5", "30", "ttys1"], ["5", "1", "5", "??"]);
    expect(hasJobControlShell(processes, "30")).toBe(false);
  });

  it("is missing when only a non-interactive wrapper stands between app and terminal", () => {
    const processes = table(
      ["30", "20", "20", "ttys1"],
      ["20", "5", "20", "ttys1"],
      ["5", "1", "5", "??"],
    );
    expect(hasJobControlShell(processes, "30")).toBe(false);
  });

  it("is assumed when the processes cannot be listed", () => {
    expect(hasJobControlShell(table(), "30")).toBe(true);
  });
});
