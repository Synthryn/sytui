import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  appModule,
  closureDirectories,
  extractFence,
  nativeMatchesHost,
} from "./clean-consumer.mjs";
import { packedFilename } from "./offline-consumer-packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

void test("npm pack output is read in both the array and the keyed-object shape", () => {
  const record = { filename: "synthryn-sytui-1.0.0.tgz" };
  assert.equal(packedFilename(JSON.stringify([record])), record.filename);
  assert.equal(packedFilename(JSON.stringify({ "@synthryn/sytui": record })), record.filename);
});

void test("extractFence returns the first block of a language after the heading", () => {
  const markdown = "```tsx\nwrong\n```\n## Here\n\n```sh\nno\n```\n```tsx\nyes\n```\n";
  assert.equal(extractFence(markdown, "## Here\n", "tsx"), "yes\n");
  assert.throws(() => extractFence(markdown, "## Missing\n", "tsx"), /heading not found/u);
  assert.throws(() => extractFence(markdown, "## Here\n", "json"), /no json block/u);
});

void test("the getting-started sample still splits into an importable App and its run entry", () => {
  const main = extractFence(
    readFileSync(join(ROOT, "docs/getting-started.md"), "utf8"),
    "## A first app\n",
    "tsx",
  );
  const app = appModule(main);
  assert.match(app, /export function App\(\)/u);
  assert.doesNotMatch(app, /run\(<App/u);
  assert.throws(() => appModule("function App() {}\n"), /no longer defines App/u);
});

void test("the closure holds the local dependencies of sytui, leaves first", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sytui-closure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [directory, name, dependencies] of [
    ["sytui", "@synthryn/sytui", { "@fixture/middle": "1", react: "19" }],
    ["middle", "@fixture/middle", { "@fixture/leaf": "1" }],
    ["leaf", "@fixture/leaf", {}],
    ["unrelated", "@fixture/unrelated", {}],
  ]) {
    mkdirSync(join(root, "packages", directory), { recursive: true });
    writeFileSync(
      join(root, "packages", directory, "package.json"),
      JSON.stringify({ name, dependencies }),
    );
  }
  assert.deepEqual(
    closureDirectories(root).map((directory) => basename(directory)),
    ["leaf", "middle", "sytui"],
  );
});

void test("native packages match only the host they install on", () => {
  const darwin = { os: ["darwin"], cpu: ["arm64"] };
  const gnu = { os: ["linux"], cpu: ["arm64"], libc: ["glibc"] };
  const host = { platform: "linux", arch: "arm64", glibc: true };
  assert.equal(nativeMatchesHost(gnu, host), true);
  assert.equal(nativeMatchesHost(gnu, { ...host, glibc: false }), false);
  assert.equal(nativeMatchesHost(darwin, host), false);
  assert.equal(nativeMatchesHost(darwin, { platform: "darwin", arch: "arm64" }), true);
  assert.equal(nativeMatchesHost(darwin, { platform: "darwin", arch: "x64" }), false);
});
