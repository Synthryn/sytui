#!/usr/bin/env node
// C9 clean-consumer check. Installs the packed `@synthryn/sytui` (plus the platform native package) into an
// empty temp project, writes the quickstart Counter app, runs it under a PTY (presses Enter,
// asserts the count changes and the terminal is restored) and runs its `@synthryn/sytui/testing` tests.
// The doc samples are extracted from the docs at run time, so the check fails when they rot.
//
//   node scripts/release/clean-consumer.mjs              pack the checkout and check this host
//   node scripts/release/clean-consumer.mjs pack <dir>   write tarballs + clean-consumer.json
//   node scripts/release/clean-consumer.mjs check <dir>  install <dir> into a clean project and check
//
// Third-party dependencies (react, tailwind, ...) come from the public npm registry; every
// @sytui/* package and `@synthryn/sytui` come only from the packed tarballs. Nothing is published.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PTY_DRIVER = join(ROOT, "scripts/release/clean-consumer-pty.py");
const RECORD = "clean-consumer.json";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function run(
  command,
  args,
  {
    cwd,
    label,
    env = { ...process.env, COREPACK_ENABLE_STRICT: "0" },
    capture = false,
    encoding = "utf8",
  },
) {
  process.stdout.write(`clean-consumer: ${label}\n`);
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding,
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    timeout: 600_000,
    maxBuffer: 1 << 30,
  });
  if (result.error !== undefined) throw new Error(`${label} could not start: ${result.error}`);
  if (result.status !== 0) throw new Error(`${label} failed (${result.status ?? result.signal})`);
  return result.stdout;
}

/** Fenced code of `language` that follows `heading` in `markdown`. */
export function extractFence(markdown, heading, language) {
  const start = markdown.indexOf(heading);
  if (start < 0) throw new Error(`doc heading not found: ${heading}`);
  const match = new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "u").exec(
    markdown.slice(start),
  );
  if (match === null) throw new Error(`no ${language} block after ${heading}`);
  return match[1];
}

/** The quickstart app as an importable `App` module, minus its `run` entry line. */
export function appModule(main) {
  const entry = /^await run\(<App \/>\)\.waitUntilExit\(\);\n?/mu;
  if (!entry.test(main) || !main.includes("function App()")) {
    throw new Error("quickstart sample no longer defines App and awaits run(<App />)");
  }
  return main.replace(entry, "").replace("function App()", "export function App()");
}

/** Local package directories of `@synthryn/sytui`'s dependency closure, leaves first. */
export function closureDirectories(root = ROOT) {
  const byName = new Map();
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    const manifest = join(root, "packages", entry.name, "package.json");
    if (entry.isDirectory() && existsSync(manifest)) {
      byName.set(readJson(manifest).name, join(root, "packages", entry.name));
    }
  }
  const order = [];
  const visit = (name) => {
    const directory = byName.get(name);
    if (directory === undefined) throw new Error(`no local package for ${name}`);
    if (order.includes(directory)) return;
    for (const dependency of Object.keys(
      readJson(join(directory, "package.json")).dependencies ?? {},
    )) {
      if (byName.has(dependency)) visit(dependency);
    }
    order.push(directory);
  };
  visit("@synthryn/sytui");
  return order;
}

function hostUsesGlibc() {
  return process.report?.getReport().header.glibcVersionRuntime !== undefined;
}

/** True when npm would install this native package on the current host. */
export function nativeMatchesHost({ os, cpu, libc }, host = {}) {
  const platform = host.platform ?? process.platform;
  const arch = host.arch ?? process.arch;
  const glibc = host.glibc ?? hostUsesGlibc();
  return (
    os?.includes(platform) === true &&
    cpu?.includes(arch) === true &&
    (libc === undefined || (platform === "linux" && libc.includes(glibc ? "glibc" : "musl")))
  );
}

function npmPack(directory, destination) {
  const output = run(
    "npm",
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json", "--loglevel=error"],
    {
      cwd: directory,
      label: `npm pack ${directory.slice(ROOT.length + 1)}`,
      capture: true,
    },
  );
  return join(destination, JSON.parse(output)[0].filename);
}

export function packClosure(destination, root = ROOT) {
  mkdirSync(destination, { recursive: true });
  const packages = closureDirectories(root).map((directory) => {
    if (!existsSync(join(directory, "dist"))) {
      throw new Error(`${directory} is not built; run pnpm run build first`);
    }
    return {
      name: readJson(join(directory, "package.json")).name,
      file: basename(npmPack(directory, destination)),
    };
  });
  // Only staged cells (native/<cell>/dist/native) ship a binary; the rest are empty shells.
  const natives = [];
  for (const entry of readdirSync(join(root, "native"), { withFileTypes: true })) {
    const directory = join(root, "native", entry.name);
    if (!entry.isDirectory() || !existsSync(join(directory, "dist/native"))) continue;
    const manifest = readJson(join(directory, "package.json"));
    natives.push({
      name: manifest.name,
      file: basename(npmPack(directory, destination)),
      os: manifest.os,
      cpu: manifest.cpu,
      libc: manifest.libc,
    });
  }
  writeFileSync(join(destination, RECORD), `${JSON.stringify({ packages, natives }, null, 2)}\n`);
}

const TSCONFIG = {
  compilerOptions: {
    jsx: "react-jsx",
    jsxImportSource: "@synthryn/sytui",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    target: "ES2023",
    strict: true,
    skipLibCheck: true,
    types: ["node"],
    rootDir: "src",
    outDir: "dist",
  },
  include: ["src"],
};

const COUNTER_TEST = `import assert from "node:assert/strict";
import test from "node:test";
import { render } from "@synthryn/sytui/testing";
import { App } from "./app.js";

test("Add one increments the counter", async () => {
  const { user, getByRole, getByText, frame, unmount } = await render(<App />, {
    columns: 80,
    rows: 24,
  });
  try {
    assert.ok(getByText("count: 0"));
    await user.press(getByRole("button", { name: "Add one" }));
    assert.ok(getByText("count: 1"));
    assert.match(frame(), /count: 1/u);
  } finally {
    await unmount();
  }
});
`;

export function checkConsumer(archives) {
  const { packages, natives } = readJson(join(archives, RECORD));
  const matching = natives.filter((native) => nativeMatchesHost(native));
  if (matching.length !== 1) {
    throw new Error(
      `expected one native package for ${process.platform}-${process.arch}, found ${matching.length}: ` +
        `${natives.map(({ name }) => name).join(", ") || "none packed"}`,
    );
  }
  const gettingStarted = readFileSync(join(ROOT, "docs/getting-started.md"), "utf8");
  const main = extractFence(gettingStarted, "## A first app\n", "tsx");
  const readmeTest = extractFence(gettingStarted, "## Test your app\n", "tsx");
  const project = mkdtempSync(join(tmpdir(), "sytui-clean-consumer-"));
  let succeeded = false;
  try {
    const local = Object.fromEntries(
      [...packages, matching[0]].map(({ name, file }) => [name, `file:${resolve(archives, file)}`]),
    );
    writeFileSync(
      join(project, "package.json"),
      `${JSON.stringify(
        {
          name: "sytui-clean-consumer",
          version: "0.0.0",
          private: true,
          type: "module",
          dependencies: { ...local, react: "19.3.1" },
          devDependencies: { "@types/node": "^22", "@types/react": "19.3.0", typescript: "^7.0.2" },
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(join(project, "tsconfig.json"), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
    mkdirSync(join(project, "src"));
    writeFileSync(join(project, "src/main.tsx"), main);
    writeFileSync(join(project, "src/app.tsx"), appModule(main));
    writeFileSync(join(project, "src/counter.test.tsx"), COUNTER_TEST);
    writeFileSync(join(project, "src/readme-testing.tsx"), readmeTest);

    run("npm", ["install", "--no-audit", "--no-fund", "--package-lock=false", "--loglevel=error"], {
      cwd: project,
      label: `npm install in clean project (${[...packages, matching[0]].length} local tarballs)`,
    });
    run("npx", ["tsc", "-p", "tsconfig.json"], {
      cwd: project,
      label: "tsc --strict (jsxImportSource @synthryn/sytui)",
    });
    const pty = run("python3", [PTY_DRIVER, project, process.execPath, "dist/main.js"], {
      cwd: project,
      label: "PTY: run Counter, press Enter, Ctrl+C",
      capture: true,
    });
    process.stdout.write(pty);
    run(process.execPath, ["--test", "dist/counter.test.js"], {
      cwd: project,
      label: "@synthryn/sytui/testing: Counter test",
    });
    run(process.execPath, ["dist/readme-testing.js"], {
      cwd: project,
      label: "@synthryn/sytui/testing: README testing sample",
    });
    succeeded = true;
  } finally {
    if (succeeded || process.env.SYTUI_QUAL_KEEP_CONSUMER === undefined) {
      rmSync(project, { recursive: true, force: true });
    } else {
      process.stdout.write(`clean-consumer: kept ${project}\n`);
    }
  }
  process.stdout.write(
    `clean-consumer: PASS on ${process.platform}-${process.arch} with ${matching[0].name}\n`,
  );
}

const LINUX_PRODUCER_IMAGE =
  "quay.io/pypa/manylinux_2_28_aarch64@sha256:ad74e53b713f3b07d8c889c526dc0c6500da9827b45e38739570875fef52e28f";
const LINUX_CONSUMER_IMAGE = "node:22.22.1-bookworm";

function docker(args, options) {
  return run("docker", args, options);
}

/** Packs on this host, builds linux-arm64-gnu in the pinned producer image, checks in a Node container. */
export function checkLinux(archives) {
  const stage = join(archives, "linux-native");
  mkdirSync(stage, { recursive: true });
  const source = run("git", ["archive", "HEAD", "--format=tar"], {
    cwd: ROOT,
    label: "git archive HEAD",
    capture: true,
    encoding: "buffer",
  });
  const build = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "-i",
      "--platform",
      "linux/arm64",
      "-v",
      `${join(ROOT, "scripts/release/clean-consumer-linux-native.sh")}:/build.sh:ro`,
      "-v",
      `${stage}:/out`,
      LINUX_PRODUCER_IMAGE,
      "sh",
      "/build.sh",
    ],
    { input: source, stdio: ["pipe", "inherit", "inherit"], timeout: 3_600_000 },
  );
  if (build.status !== 0) throw new Error(`linux native build failed (${build.status})`);
  const [tarball] = readdirSync(stage).filter((name) => name.endsWith(".tgz"));
  if (tarball === undefined) throw new Error(`linux native build wrote no tarball to ${stage}`);
  const record = readJson(join(archives, RECORD));
  const manifest = JSON.parse(
    run("tar", ["-xOf", join(stage, tarball), "package/package.json"], {
      cwd: archives,
      label: "reading linux native manifest",
      capture: true,
    }),
  );
  record.natives.push({
    name: manifest.name,
    file: join("linux-native", tarball),
    os: manifest.os,
    cpu: manifest.cpu,
    libc: manifest.libc,
  });
  writeFileSync(join(archives, RECORD), `${JSON.stringify(record, null, 2)}\n`);
  docker(
    [
      "run",
      "--rm",
      "--platform",
      "linux/arm64",
      "-v",
      `${ROOT}:/src:ro`,
      "-v",
      `${archives}:/archives:ro`,
      LINUX_CONSUMER_IMAGE,
      "node",
      "/src/scripts/release/clean-consumer.mjs",
      "check",
      "/archives",
    ],
    { label: `linux-arm64 consumer check in ${LINUX_CONSUMER_IMAGE}` },
  );
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  const [command, directory] = process.argv.slice(2);
  try {
    if (command === "pack" && directory !== undefined) packClosure(resolve(directory));
    else if (command === "check" && directory !== undefined) checkConsumer(resolve(directory));
    else if (command === undefined || command === "linux") {
      // Colima/Docker Desktop share $HOME, not the system temp directory, with the VM.
      const base = command === "linux" ? join(homedir(), ".cache") : tmpdir();
      mkdirSync(base, { recursive: true });
      const archives = mkdtempSync(join(base, "sytui-clean-consumer-archives-"));
      try {
        packClosure(archives);
        if (command === "linux") checkLinux(archives);
        else checkConsumer(archives);
      } finally {
        rmSync(archives, { recursive: true, force: true });
      }
    } else {
      throw new Error("usage: clean-consumer.mjs [linux | pack <dir> | check <dir>]");
    }
  } catch (error) {
    process.stderr.write(
      `clean-consumer: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
