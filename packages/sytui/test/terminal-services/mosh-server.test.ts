import { describe, expect, it } from "vitest";
import { underMoshServer, type ProcessParent } from "../../src/terminal-services/mosh-server.ts";

function tree(rows: Readonly<Record<number, readonly [number, string]>>): ProcessParent {
  return (pid) => {
    const row = rows[pid];
    return row === undefined ? null : { parent: row[0], name: row[1] };
  };
}

describe("mosh-server ancestor", () => {
  it("is found above the shell, by name or by path", () => {
    const linux = tree({ 30: [20, "bash"], 20: [1, "mosh-server"] });
    const darwin = tree({ 30: [20, "-zsh"], 20: [1, "/opt/homebrew/bin/mosh-server"] });
    expect(underMoshServer(30, linux)).toBe(true);
    expect(underMoshServer(30, darwin)).toBe(true);
  });

  it("is not found under sshd, a lost parent or a cycle", () => {
    expect(underMoshServer(30, tree({ 30: [20, "bash"], 20: [1, "sshd"] }))).toBe(false);
    expect(underMoshServer(30, tree({}))).toBe(false);
    expect(underMoshServer(30, tree({ 30: [30, "bash"] }))).toBe(false);
  });
});
