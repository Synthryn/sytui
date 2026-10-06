import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "..");

void test(
  "scrubs inherited Cargo variables before the GNU producer",
  { skip: process.platform === "win32" },
  () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const lines = workflow.split(/\r?\n/u);
    const stepIndex = lines.findIndex(
      (line) => line.trim() === "- name: Reject ambient GNU producer tools",
    );
    assert.notEqual(stepIndex, -1, "GNU shadow producer workflow step must exist");

    const stepLines = [];
    for (let index = stepIndex; index < lines.length; index += 1) {
      if (index > stepIndex && /^ {6}- name: /u.test(lines[index])) break;
      stepLines.push(lines[index]);
    }
    const step = stepLines.join("\n");
    for (const declaration of [
      "CARGO_BUILD_TARGET: ${{ matrix.target }}",
      "CARGO_TARGET_DIR: ${{ runner.temp }}/sytui-gnu-shadow-target",
      "SOURCE_DATE_EPOCH: 0",
      "SYTUI_NATIVE_CELL: ${{ matrix.cell }}",
      'SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "0"',
      "SYTUI_GNU_TOOLCHAIN_ROOT: ${{ runner.temp }}/sytui-gnu-toolchain",
    ]) {
      assert.ok(step.includes(declaration), `workflow env must preserve ${declaration}`);
    }

    const runIndex = stepLines.findIndex((line) => line.trim() === "run: |");
    assert.notEqual(runIndex, -1, "GNU shadow producer workflow step must have a shell body");
    const shellLines = [];
    for (const line of stepLines.slice(runIndex + 1)) {
      if (line.length > 0 && !line.startsWith("          ")) break;
      shellLines.push(line.length === 0 ? "" : line.slice(10));
    }
    const shell = shellLines.join("\n");
    assert.match(shell, /for TOOL in gcc ld ld\.bfd readelf objcopy;/u);

    const fixture = mkdtempSync(join(tmpdir(), "sytui-gnu-shadow-env-"));
    try {
      const fakeBin = join(fixture, "bin");
      const captureDir = join(fixture, "capture");
      mkdirSync(fakeBin);
      mkdirSync(captureDir);
      const npmStub = [
        "#!/bin/sh",
        "set -eu",
        `printf '%s\\n' "\${CARGO_INCREMENTAL-<unset>}" "\${CARGO_TERM_COLOR-<unset>}" "\${CARGO_UNRELATED_KEEP-<unset>}" "\${CARGO_BUILD_TARGET-<unset>}" "\${CARGO_TARGET_DIR-<unset>}" "\${SOURCE_DATE_EPOCH-<unset>}" "\${SYTUI_NATIVE_CELL-<unset>}" "\${SYTUI_NATIVE_VERIFY_REPRODUCIBLE-<unset>}" "\${SYTUI_GNU_TOOLCHAIN_ROOT-<unset>}" "$PATH" > "$CAPTURE_DIR/environment"`,
        `printf '%s\\n' "$@" > "$CAPTURE_DIR/arguments"`,
        'if [ -n "${MARKER_TOOL-}" ]; then : > "$RUNNER_TEMP/sytui-gnu-shadow/$MARKER_TOOL.invoked"; fi',
      ].join("\n");
      const npmPath = join(fakeBin, "npm");
      writeFileSync(npmPath, `${npmStub}\n`);
      chmodSync(npmPath, 0o755);

      const runProducer = (markerTool) =>
        spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", shell], {
          cwd: ROOT,
          encoding: "utf8",
          env: {
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
            RUNNER_TEMP: fixture,
            CAPTURE_DIR: captureDir,
            CARGO_INCREMENTAL: "1",
            CARGO_TERM_COLOR: "always",
            CARGO_UNRELATED_KEEP: "preserved",
            CARGO_BUILD_TARGET: "x86_64-unknown-linux-gnu",
            CARGO_TARGET_DIR: join(fixture, "sytui-gnu-shadow-target"),
            SOURCE_DATE_EPOCH: "0",
            SYTUI_NATIVE_CELL: "linux-x64-gnu",
            SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "0",
            SYTUI_GNU_TOOLCHAIN_ROOT: join(fixture, "sytui-gnu-toolchain"),
            ...(markerTool === undefined ? {} : { MARKER_TOOL: markerTool }),
          },
        });

      const result = runProducer(undefined);
      assert.equal(result.status, 0, result.stderr);
      const observedEnvironment = readFileSync(join(captureDir, "environment"), "utf8")
        .trimEnd()
        .split(/\r?\n/u);
      assert.deepEqual(observedEnvironment.slice(0, 9), [
        "<unset>",
        "<unset>",
        "preserved",
        "x86_64-unknown-linux-gnu",
        join(fixture, "sytui-gnu-shadow-target"),
        "0",
        "linux-x64-gnu",
        "0",
        join(fixture, "sytui-gnu-toolchain"),
      ]);
      assert.equal(
        observedEnvironment[9],
        `${join(fixture, "sytui-gnu-shadow")}:${fakeBin}:${process.env.PATH ?? ""}`,
      );
      assert.deepEqual(
        readFileSync(join(captureDir, "arguments"), "utf8").trimEnd().split(/\r?\n/u),
        ["--prefix", "packages/sytui-host-node", "run", "build:native"],
      );

      const markerResult = runProducer("gcc");
      assert.notEqual(
        markerResult.status,
        0,
        "producer-tool marker must fail the shadow assertions",
      );
      assert.equal(existsSync(join(fixture, "sytui-gnu-shadow", "gcc.invoked")), true);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

void test(
  "provisions and authenticates the pinned GNU x64 closure before hosted checks",
  { skip: process.platform === "win32" },
  () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const checkJob = workflow.match(/\n  check:\n([\s\S]*?)(?=\n  docs:\n)/u)?.[1];
    assert.ok(checkJob, "hosted check job must exist");
    const stepName = "Provision hosted GNU producer closure";
    const stepIndex = checkJob.indexOf(`      - name: ${stepName}`);
    assert.notEqual(stepIndex, -1, "hosted GNU closure step must exist");
    const nextStepIndex = checkJob.indexOf("\n      - name: ", stepIndex + 1);
    const step = checkJob.slice(stepIndex, nextStepIndex === -1 ? undefined : nextStepIndex);
    assert.ok(
      stepIndex < checkJob.indexOf("      - name: Install dependencies"),
      "hosted GNU closure must be authenticated before installing check dependencies",
    );
    assert.ok(
      stepIndex < checkJob.indexOf("      - name: Run checks"),
      "hosted GNU closure must be authenticated before running checks",
    );
    assert.match(step, /if: \$\{\{ env\.ACT != 'true' \}\}/u);

    const target = "x86_64-unknown-linux-gnu";
    const schema = JSON.parse(
      readFileSync(join(ROOT, "packages/sytui-host-node/native-provenance-schema.json"), "utf8"),
    );
    const producer = schema.build.cargo.gnuTargetConfigurations[target].producer;
    for (const declaration of [
      `PRODUCER_IMAGE: ${producer.image}`,
      `SYTUI_GNU_MACHINE: ${producer.machine}`,
      "SYTUI_GNU_TOOLCHAIN_ROOT: ${{ runner.temp }}/sytui-gnu-toolchain",
      `TARGET: ${target}`,
    ]) {
      assert.ok(step.includes(declaration), `hosted closure must preserve ${declaration}`);
    }

    const stepLines = step.split(/\r?\n/u);
    const runIndex = stepLines.findIndex((line) => line.trim() === "run: |");
    assert.notEqual(runIndex, -1, "hosted GNU closure step must have a shell body");
    const shellLines = [];
    for (const line of stepLines.slice(runIndex + 1)) {
      if (line.length > 0 && !line.startsWith("          ")) break;
      shellLines.push(line.length === 0 ? "" : line.slice(10));
    }
    const shell = shellLines.join("\n");
    assert.match(shell, /gnuTargetConfigurations\[process\.env\.TARGET\]\.producer\.archivePaths/u);
    assert.match(
      shell,
      /authenticateGnuProducerClosure\(\{ target: "x86_64-unknown-linux-gnu" \}\)/u,
    );
    assert.match(shell, /configuration\.producer\.machine !== process\.env\.SYTUI_GNU_MACHINE/u);
    assert.match(shell, /configuration\.producer\.image !== process\.env\.PRODUCER_IMAGE/u);
    assert.match(shell, /docker export "\$CONTAINER_ID" \| tar -C "\$SYTUI_GNU_TOOLCHAIN_ROOT"/u);
    assert.match(shell, /"\$\{PRODUCER_PATHS\[@\]\}"/u);
    assert.match(shell, />> "\$GITHUB_ENV"/u);

    const fixture = mkdtempSync(join(tmpdir(), "sytui-hosted-gnu-closure-"));
    try {
      const fakeBin = join(fixture, "bin");
      const archiveRoot = join(fixture, "archive-root");
      const toolchainRoot = join(fixture, "sytui-gnu-toolchain");
      const githubEnv = join(fixture, "github-env");
      const archive = join(fixture, "producer.tar");
      const archivePathsFile = join(fixture, "archive-paths");
      const dockerCalls = join(fixture, "docker-calls");
      const authSource = join(fixture, "auth-source");
      mkdirSync(fakeBin);
      mkdirSync(archiveRoot);
      writeFileSync(githubEnv, "");
      writeFileSync(archivePathsFile, `${producer.archivePaths.join("\n")}\n`);
      for (const archivePath of producer.archivePaths) {
        const archiveEntry = join(archiveRoot, archivePath);
        if (archivePath === "lib" || archivePath === "lib64") {
          mkdirSync(archiveEntry, { recursive: true });
        } else {
          mkdirSync(dirname(archiveEntry), { recursive: true });
          writeFileSync(archiveEntry, "placeholder producer file");
        }
      }
      writeFileSync(join(archiveRoot, "not-in-schema"), "must not be transferred");
      const archiveResult = spawnSync(
        "tar",
        ["-cf", archive, "-C", archiveRoot, ...producer.archivePaths, "not-in-schema"],
        { encoding: "utf8" },
      );
      assert.equal(archiveResult.status, 0, archiveResult.stderr);

      const dockerStub = [
        "#!/bin/sh",
        "set -eu",
        'printf "%s\\n" "$*" >> "$DOCKER_CALLS"',
        'case "$1" in',
        '  pull) test "$2" = "$EXPECTED_IMAGE" ;;',
        '  create) test "$2" = "$EXPECTED_IMAGE"; printf "fixture-container\\n" ;;',
        '  export) test "$2" = "fixture-container"; cat "$ARCHIVE" ;;',
        '  rm) test "$2" = "fixture-container" ;;',
        "  *) exit 96 ;;",
        "esac",
      ].join("\n");
      writeFileSync(join(fakeBin, "docker"), `${dockerStub}\n`);
      chmodSync(join(fakeBin, "docker"), 0o755);

      const nodeStub = [
        "#!/bin/sh",
        "set -eu",
        'if [ "${1-}" = "-e" ]; then cat "$ARCHIVE_PATHS"; exit 0; fi',
        'if [ "${1-}" = "--input-type=module" ] && [ "${2-}" = "-e" ]; then',
        '  printf "%s\\n" "$3" > "$AUTH_SOURCE"',
        '  if [ "${AUTH_FAIL-0}" = "1" ]; then exit 47; fi',
        "  exit 0",
        "fi",
        "exit 97",
      ].join("\n");
      writeFileSync(join(fakeBin, "node"), `${nodeStub}\n`);
      chmodSync(join(fakeBin, "node"), 0o755);
      writeFileSync(join(fakeBin, "uname"), "#!/bin/sh\nprintf 'x86_64\\n'\n");
      chmodSync(join(fakeBin, "uname"), 0o755);

      const runProvision = (authFails) =>
        spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", shell], {
          cwd: ROOT,
          encoding: "utf8",
          env: {
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
            RUNNER_TEMP: fixture,
            GITHUB_ENV: githubEnv,
            PRODUCER_IMAGE: producer.image,
            SYTUI_GNU_TOOLCHAIN_ROOT: toolchainRoot,
            SYTUI_GNU_MACHINE: producer.machine,
            TARGET: target,
            EXPECTED_IMAGE: producer.image,
            ARCHIVE: archive,
            ARCHIVE_PATHS: archivePathsFile,
            DOCKER_CALLS: dockerCalls,
            AUTH_SOURCE: authSource,
            AUTH_FAIL: authFails ? "1" : "0",
          },
        });

      const result = runProvision(false);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(existsSync(join(toolchainRoot, "usr/bin/gcc")), true);
      assert.equal(existsSync(join(toolchainRoot, "not-in-schema")), false);
      assert.match(
        readFileSync(authSource, "utf8"),
        /authenticateGnuProducerClosure\(\{ target: "x86_64-unknown-linux-gnu" \}\)/u,
      );
      assert.deepEqual(readFileSync(githubEnv, "utf8").trimEnd().split(/\r?\n/u), [
        `SYTUI_GNU_TOOLCHAIN_ROOT=${toolchainRoot}`,
        `SYTUI_GNU_MACHINE=${producer.machine}`,
      ]);
      assert.deepEqual(readFileSync(dockerCalls, "utf8").trimEnd().split(/\r?\n/u), [
        `pull ${producer.image}`,
        `create ${producer.image}`,
        "export fixture-container",
        "rm fixture-container",
      ]);

      writeFileSync(githubEnv, "");
      writeFileSync(dockerCalls, "");
      rmSync(authSource, { force: true });
      rmSync(toolchainRoot, { force: true, recursive: true });
      const failedAuthentication = runProvision(true);
      assert.notEqual(
        failedAuthentication.status,
        0,
        "failed closure authentication must fail the step",
      );
      assert.equal(readFileSync(githubEnv, "utf8"), "");
      assert.match(readFileSync(authSource, "utf8"), /authenticateGnuProducerClosure/u);
      assert.match(
        readFileSync(dockerCalls, "utf8"),
        new RegExp(`pull ${producer.image.replaceAll(".", "\\.")}`, "u"),
      );
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);
