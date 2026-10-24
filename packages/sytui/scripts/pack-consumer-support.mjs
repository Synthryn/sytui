import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { externalPackageDirectories, tarballDigests } from "./pack-registry.mjs";
import { runCommand } from "./pack-check.mjs";

export function runAppFrameOcclusionPtyConsumer(directory, environment) {
  return runCommand(
    typeof process.versions.bun === "string" ? environment.npm_node_execpath : process.execPath,
    ["--test", "--test-concurrency=1", "test/app-frame-occlusion-pty.test.mjs"],
    {
      cwd: join(directory, "packages/sytui"),
      // node-pty's harness needs Node; the consumer must still use the target runtime.
      env: { ...environment, SYTUI_TEST_RUNTIME_EXECUTABLE: process.execPath },
      label: "running packed AppShell occlusion PTY tests",
    },
  );
}

export function packOfflineExternalPackages(tarballs, entries, additionalNames, pack) {
  for (const [name, directory] of externalPackageDirectories(
    [...tarballs.keys(), ...additionalNames],
    entries,
  )) {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    const required = { react: "19.3.0", "react-reconciler": "0.34.0", "@types/react": "19.3.0" }[
      name
    ];
    if (required !== undefined && manifest.version !== required) {
      throw new Error(`packed consumer requires ${name}@${required}`);
    }
    tarballs.set(name, pack({ directory, manifest }));
  }
}

export function printReactArtifacts(tarballs, npm, installArgs, environment) {
  const tar = process.platform === "win32" ? "tar.exe" : "tar";
  for (const [name, tarball] of tarballs) {
    process.stdout.write(`sytui-pack artifact ${name} sha256=${tarballDigests(tarball).sha256}\n`);
    process.stdout.write(
      runCommand(tar, ["-tzf", tarball], {
        env: environment,
        label: `listing ${name} package contents`,
      }),
    );
  }
  process.stdout.write(
    `sytui-pack consumer command: ${npm.command} ${[...npm.args, ...installArgs].join(" ")} (cold empty cache, unreachable registry)\n`,
  );
}

export function printReactPeers(npm, directory, environment) {
  process.stdout.write(
    runCommand(npm.command, [...npm.args, "ls", "react", "react-reconciler", "@types/react"], {
      cwd: directory,
      env: environment,
      label: "checking installed React peer resolution",
    }),
  );
}

export function runReactTsxConsumer(directory, environment, typescriptCli) {
  process.stdout.write(
    "sytui-pack consumer command: tsc --project tsconfig.json --noEmit false --outDir compiled && node compiled/verify.js\n",
  );
  runCommand(
    process.execPath,
    [typescriptCli, "--project", "tsconfig.json", "--noEmit", "false", "--outDir", "compiled"],
    {
      cwd: directory,
      env: environment,
      label: "compiling installed React TSX",
    },
  );
  process.stdout.write(
    runCommand(process.execPath, ["compiled/verify.js"], {
      cwd: directory,
      env: environment,
      label: "rendering installed React TSX through native host",
    }),
  );
  process.stdout.write(
    "sytui-pack: installed strict React TSX rendered native frame and dispatched Enter\n",
  );
  assertInstalledCompatibilityError(directory, environment);
}

function assertInstalledCompatibilityError(directory, environment) {
  const path = join(directory, "node_modules/react-reconciler/package.json");
  const original = readFileSync(path);
  try {
    writeFileSync(path, JSON.stringify({ ...JSON.parse(original.toString()), version: "0.33.0" }));
    process.stdout.write(
      "sytui-pack consumer command: node --input-type=module -e <unsupported reconciler public-import assertion>\n",
    );
    runCommand(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import assert from "node:assert/strict";
      await assert.rejects(import("@sytui/react"), (error) => {
        assert.equal(error.code, "SYTUI_REACT_INCOMPATIBLE_VERSION");
        assert.equal(error.message, "SyTUI React compatibility error: requires react >=19.3.0 <20 and react-reconciler 0.34.0.");
        assert.equal(error.remedy, "Install react@19.3.0 and react-reconciler@0.34.0, remove incompatible overrides, and reinstall @sytui/react.");
        return true;
      });
    `,
      ],
      {
        cwd: directory,
        env: environment,
        label: "rejecting installed incompatible reconciler",
      },
    );
    process.stdout.write(
      "sytui-pack: incompatible installed reconciler rejected with deterministic remedy\n",
    );
  } finally {
    writeFileSync(path, original);
  }
}

export function writeConsumerPackageManifest(
  directory,
  directNames,
  tarballs,
  { devDependencies = {} } = {},
) {
  const dependencies = Object.fromEntries(
    directNames.map((name) => {
      const tarball = tarballs.get(name);
      if (tarball === undefined) throw new Error(`missing packed tarball for ${name}`);
      return [name, `file:${tarball}`];
    }),
  );
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-clean-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
        ...(Object.keys(devDependencies).length === 0 ? {} : { devDependencies }),
      },
      null,
      2,
    )}\n`,
  );
}
