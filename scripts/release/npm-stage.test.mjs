import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { copyTracked, publish, stageNatives } from "./npm-stage.mjs";

const BINARY = "native bytes";
const SHA256 = createHash("sha256").update(BINARY).digest("hex");

function fixture(context, attestation) {
  const root = mkdtempSync(join(tmpdir(), "sytui-npm-stage-test-"));
  context.after(() => rmSync(root, { force: true, recursive: true }));
  const cell = join(root, "native/darwin-arm64");
  mkdirSync(join(cell, "dist/native"), { recursive: true });
  writeFileSync(
    join(cell, "package.json"),
    JSON.stringify({ name: "@synthryn/sytui-darwin-arm64", version: "1.0.0", private: true }),
  );
  writeFileSync(
    join(cell, "native-artifacts.json"),
    JSON.stringify({
      cells: [{ id: "darwin-arm64", attestation: "dist/native/a.node.provenance.json" }],
    }),
  );
  writeFileSync(join(cell, "dist/native/a.node"), BINARY);
  if (attestation !== undefined) {
    writeFileSync(join(cell, "dist/native/a.node.provenance.json"), JSON.stringify(attestation));
  }
  const out = join(root, "out");
  mkdirSync(out);
  return { root, cell, out };
}

void test("natives refuses a development build and names the mark", (context) => {
  const { root, out } = fixture(context, { sha256: SHA256, development: true });
  assert.throws(() => stageNatives(out, {}, root), /development: true/u);
  assert.deepEqual(readdirSync(out), []);
});

void test("natives refuses a module that its attestation does not describe", (context) => {
  for (const attestation of [undefined, { sha256: "0".repeat(64) }]) {
    const { root, out } = fixture(context, attestation);
    assert.throws(() => stageNatives(out, {}, root), /attestation/u);
    assert.deepEqual(readdirSync(out), []);
  }
});

void test("publish refuses a tarball holding a development build before publishing anything", (context) => {
  const { cell, out } = fixture(context, { sha256: SHA256, development: true });
  const work = mkdtempSync(join(tmpdir(), "sytui-npm-stage-test-"));
  context.after(() => rmSync(work, { force: true, recursive: true }));
  execFileSync("cp", ["-R", cell, join(work, "package")]);
  execFileSync("tar", ["-czf", join(out, "dev.tgz"), "-C", work, "package"]);
  assert.throws(() => publish(out, { tag: "next", dryRun: true }), /development: true/u);
});

void test("a shipped directory holds only what git tracks", (context) => {
  const root = mkdtempSync(join(tmpdir(), "sytui-npm-stage-test-"));
  context.after(() => rmSync(root, { force: true, recursive: true }));
  const tree = join(root, "tree");
  const put = (path, text) => {
    mkdirSync(join(tree, path, ".."), { recursive: true });
    writeFileSync(join(tree, path), text);
  };
  put(".gitignore", ".env\n.sytui-dev/\n");
  put("examples/chat/app.tsx", "tracked");
  execFileSync("git", ["init", "-q"], { cwd: tree });
  execFileSync("git", ["add", "."], { cwd: tree });
  put("examples/chat/.env", "SECRET=1");
  put("examples/chat/.sytui-dev/main.js", "cache");
  put("examples/chat/draft.tsx", "untracked");
  const out = join(root, "out");
  copyTracked(tree, ["examples"], out);
  assert.deepEqual(readdirSync(join(out, "examples/chat")), ["app.tsx"]);
  assert.ok(!existsSync(join(out, ".gitignore")));
});
