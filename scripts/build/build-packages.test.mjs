import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { assertFontsEmbeddedOnce, buildPackages } from "./build-packages.mjs";

const SENTINELS = [
  "packages/sytui/dist/index.js",
  "packages/sytui/dist/native/addon.node",
  "showcase/dist/stale.js",
];

function write(root, path, contents) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

function fixture({
  scripts = { build: "node build.mjs", "build:typescript": "node typescript-build.mjs" },
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "sytui-build-preflight-"));
  write(
    root,
    "packages/sytui/package.json",
    `${JSON.stringify({ name: "@synthryn/sytui", scripts })}\n`,
  );
  write(root, "packages/sytui/dist/index.js", "sytui output\n");
  write(root, "packages/sytui/dist/native/addon.node", "native output\n");
  write(root, "showcase/package.json", '{"name":"@synthryn/sytui-showcase"}\n');
  write(root, "showcase/dist/stale.js", "showcase output\n");
  return root;
}

function snapshot(root) {
  return new Map(SENTINELS.map((path) => [path, readFileSync(join(root, path))]));
}

export function registerBuildPackageTests() {
  void test("refuses a native library that embeds a bundled font twice", () => {
    const root = fixture();
    try {
      write(root, "crates/sytui-engine-text/assets/fonts/face.ttf", "FONT");
      write(root, "packages/sytui/dist/native/addon.node", "code FONT code");
      assert.doesNotThrow(() => assertFontsEmbeddedOnce(root));
      write(root, "packages/sytui/dist/native/addon.node", "code FONT code FONT");
      assert.throws(() => assertFontsEmbeddedOnce(root), /face\.ttf more than once/u);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  void test("preflights every package script before cleaning outputs", () => {
    for (const scripts of [{}, { build: 7 }, { build: " \t" }]) {
      const root = fixture({ scripts });
      try {
        const before = snapshot(root);
        let executions = 0;
        assert.throws(
          () =>
            buildPackages({
              root,
              execute() {
                executions += 1;
              },
            }),
          /invalid script build/u,
        );
        assert.deepEqual(snapshot(root), before);
        assert.equal(executions, 0);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    }
  });

  void test("preserves outputs and execution when admission throws", () => {
    const root = fixture();
    const failure = new Error("admission rejected");
    try {
      const before = snapshot(root);
      let executions = 0;
      assert.throws(
        () =>
          buildPackages({
            root,
            admit() {
              throw failure;
            },
            execute() {
              executions += 1;
            },
          }),
        (error) => error === failure,
      );
      assert.deepEqual(snapshot(root), before);
      assert.equal(executions, 0);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  void test("admits the immutable TypeScript plan before cleanup", () => {
    const root = fixture();
    const calls = [];
    try {
      const before = snapshot(root);
      buildPackages({
        root,
        script: "build:typescript",
        admit(plan) {
          const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
          assert.deepEqual(plan, [
            {
              pnpm,
              root,
              directory: join(root, "packages/sytui"),
              name: "@synthryn/sytui",
              script: "build:typescript",
              command: "node typescript-build.mjs",
            },
          ]);
          assert.equal(Object.isFrozen(plan), true);
          assert.ok(plan.every(Object.isFrozen));
          assert.throws(() => {
            plan[0].script = "build";
          }, TypeError);
          assert.throws(() => plan.push({}), TypeError);
          assert.deepEqual(snapshot(root), before);
        },
        execute(details) {
          calls.push(details);
        },
      });

      assert.deepEqual(
        calls.map(({ name, script }) => [name, script]),
        [["@synthryn/sytui", "build:typescript"]],
      );
      assert.equal(existsSync(join(root, "packages/sytui/dist/index.js")), false);
      assert.equal(existsSync(join(root, "showcase/dist/stale.js")), false);
      assert.equal(
        readFileSync(join(root, "packages/sytui/dist/native/addon.node"), "utf8"),
        "native output\n",
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  registerDefaultAndAsyncAdmissionTests();
}

function registerDefaultAndAsyncAdmissionTests() {
  void test("keeps default builds on the package build script", () => {
    const root = fixture();
    const calls = [];
    try {
      buildPackages({
        root,
        execute(details) {
          calls.push(details);
        },
      });
      assert.deepEqual(
        calls.map(({ name, script }) => [name, script]),
        [["@synthryn/sytui", "build"]],
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  void test("rejects asynchronous admission before cleanup or package execution", () => {
    const root = fixture();
    try {
      const before = snapshot(root);
      let executions = 0;
      const asynchronousAdmission = /** @type {unknown} */ (Promise.resolve(true));
      assert.throws(
        () =>
          buildPackages({
            root,
            admit: () => asynchronousAdmission,
            execute() {
              executions += 1;
            },
          }),
        /admission must be synchronous/u,
      );
      assert.deepEqual(snapshot(root), before);
      assert.equal(executions, 0);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) registerBuildPackageTests();
