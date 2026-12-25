import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { nativeTrustRoot } from "../../src/host/native-package-root.ts";

const directories: string[] = [];

function install(name: string, files: Record<string, string>): { from: URL; root: string } {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "sytui-native-root-")));
  directories.push(project);
  const root = join(project, "node_modules", ...name.split("/"));
  mkdirSync(root, { recursive: true });
  for (const [file, contents] of Object.entries(files)) writeFileSync(join(root, file), contents);
  return { from: pathToFileURL(join(project, "host.js")), root };
}

describe("native trust root", () => {
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  const name = "@synthryn/sytui-test-cell";
  const staged = {
    "package.json": JSON.stringify({ name, version: "0.0.0" }),
    "native-artifacts.json": "{}",
  };

  it("uses the installed platform package that carries a staged build", () => {
    const { from, root } = install(name, staged);
    expect(nativeTrustRoot("/host", "test-cell", undefined, from)).toBe(root);
  });

  it("falls back to a built host package when the platform package is absent or unstaged", () => {
    const empty = install("@sytui/other", { "package.json": "{}" });
    mkdirSync(join(empty.root, "dist/native"), { recursive: true });
    expect(nativeTrustRoot(empty.root, "test-cell", undefined, empty.from)).toBe(empty.root);
    const unstaged = install(name, { "package.json": staged["package.json"] });
    expect(nativeTrustRoot("/host", "test-cell", undefined, unstaged.from)).toBe("/host");
  });

  it("names the missing platform package when neither carries a binary", () => {
    const empty = install("@sytui/other", { "package.json": "{}" });
    expect(() => nativeTrustRoot(empty.root, "linux-x64-gnu", undefined, empty.from)).toThrow(
      /install @synthryn\/sytui-linux-x64-gnu/u,
    );
  });

  it("addresses the host package for an explicit artifact path", () => {
    const { from } = install(name, staged);
    expect(nativeTrustRoot("/host", "test-cell", "dist/native/x.node", from)).toBe("/host");
  });

  it("rejects a platform package that does not identify itself", () => {
    const { from } = install(name, { ...staged, "package.json": '{"name":"@sytui/impostor"}' });
    expect(() => nativeTrustRoot("/host", "test-cell", undefined, from)).toThrow(
      /does not identify itself as @synthryn\/sytui-test-cell/u,
    );
  });
});
