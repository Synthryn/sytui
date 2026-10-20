import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildPackages } from "./build-packages.mjs";

const SENTINELS = [
  "packages/sytui-core/dist/stale.js",
  "packages/sytui-host-node/dist/index.js",
  "packages/sytui-host-node/dist/native/addon.node",
  "packages/sytui-widget/dist/stale.js",
  "examples/demo/dist/stale.js",
];

function write(root, path, contents) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

function fixture({ widgetScripts = { build: "node widget-build.mjs" } } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sytui-build-preflight-"));
  /** @type {Array<[string, Record<string, unknown>]>} */
  const packageFixtures = [
    ["sytui-core", { name: "@sytui/core", scripts: { build: "node core-build.mjs" } }],
    [
      "sytui-host-node",
      {
        name: "@sytui/host-node",
        scripts: {
          build: "npm run build:typescript && npm run build:native",
          "build:typescript": "node host-typescript-build.mjs",
        },
        dependencies: { "@sytui/core": "0.0.0" },
      },
    ],
    [
      "sytui-widget",
      {
        name: "@sytui/widget",
        scripts: widgetScripts,
        dependencies: { "@sytui/host-node": "0.0.0" },
      },
    ],
  ];
  for (const [directory, manifest] of packageFixtures) {
    write(root, `packages/${directory}/package.json`, `${JSON.stringify(manifest)}\n`);
    const output = directory === "sytui-host-node" ? "index.js" : "stale.js";
    write(root, `packages/${directory}/dist/${output}`, `${directory} output\n`);
  }
  write(root, "packages/sytui-host-node/dist/native/addon.node", "native output\n");
  write(root, "examples/demo/package.json", '{"name":"demo"}\n');
  write(root, "examples/demo/dist/stale.js", "example output\n");
  return root;
}

function snapshot(root) {
  return new Map(SENTINELS.map((path) => [path, readFileSync(join(root, path))]));
}

export function registerBuildPackageTests() {
  void test("preflights every package script before cleaning outputs", () => {
    for (const widgetScripts of [{}, { build: 7 }, { build: " \t" }]) {
      const root = fixture({ widgetScripts });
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

  void test("admits the immutable dependency-ordered TypeScript plan before cleanup", () => {
    const root = fixture();
    const calls = [];
    try {
      const before = snapshot(root);
      buildPackages({
        root,
        script: "build:typescript",
        admit(plan) {
          const npm = process.platform === "win32" ? "npm.cmd" : "npm";
          assert.deepEqual(plan, [
            {
              npm,
              root,
              directory: join(root, "packages/sytui-core"),
              name: "@sytui/core",
              script: "build",
              command: "node core-build.mjs",
            },
            {
              npm,
              root,
              directory: join(root, "packages/sytui-host-node"),
              name: "@sytui/host-node",
              script: "build:typescript",
              command: "node host-typescript-build.mjs",
            },
            {
              npm,
              root,
              directory: join(root, "packages/sytui-widget"),
              name: "@sytui/widget",
              script: "build",
              command: "node widget-build.mjs",
            },
          ]);
          assert.equal(Object.isFrozen(plan), true);
          assert.ok(plan.every(Object.isFrozen));
          assert.throws(() => {
            plan[1].script = "build";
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
        [
          ["@sytui/core", "build"],
          ["@sytui/host-node", "build:typescript"],
          ["@sytui/widget", "build"],
        ],
      );
      assert.equal(existsSync(join(root, "packages/sytui-core/dist/stale.js")), false);
      assert.equal(existsSync(join(root, "packages/sytui-host-node/dist/index.js")), false);
      assert.equal(existsSync(join(root, "packages/sytui-widget/dist/stale.js")), false);
      assert.equal(existsSync(join(root, "examples/demo/dist/stale.js")), false);
      assert.equal(
        readFileSync(join(root, "packages/sytui-host-node/dist/native/addon.node"), "utf8"),
        "native output\n",
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  void test("keeps default builds on each package's build script", () => {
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
        [
          ["@sytui/core", "build"],
          ["@sytui/host-node", "build"],
          ["@sytui/widget", "build"],
        ],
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
      assert.throws(
        () =>
          buildPackages({
            root,
            admit: () => /** @type {never} */ (Promise.resolve(true)),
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
