import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  appModule,
  closureDirectories,
  extractFence,
  nativeMatchesHost,
} from "./clean-consumer.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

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

void test("the closure is leaves-first, ends with sytui and only names local packages", () => {
  const names = closureDirectories(ROOT).map((directory) =>
    JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
  );
  assert.equal(names.at(-1).name, "@synthryn/sytui");
  const seen = new Set();
  for (const { name, dependencies = {} } of names) {
    const local = Object.keys(dependencies).filter((dependency) =>
      dependency.startsWith("@sytui/"),
    );
    assert.deepEqual(
      local.filter((dependency) => !seen.has(dependency)),
      [],
      name,
    );
    seen.add(name);
  }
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
