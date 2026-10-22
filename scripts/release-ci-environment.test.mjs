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
  "native workflow output checks accept only the canonical cell artifact",
  {
    skip: process.platform === "win32",
  },
  () => {
    const config = JSON.parse(
      readFileSync(join(ROOT, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
    );
    for (const provider of [".forgejo", ".github"]) {
      const workflow = readFileSync(join(ROOT, provider, "workflows/ci.yml"), "utf8");
      const step = workflow.match(
        /      - name: Verify native artifact outputs\n([\s\S]*?)(?=      - name:)/u,
      )?.[0];
      assert.ok(step);
      const shell = hostedStepShell(step).split(
        "node packages/sytui/scripts/native-provenance.mjs --verify-cell",
      )[0];
      const cells =
        provider === ".forgejo"
          ? config.cells.filter(({ id }) => id === "linux-x64-gnu")
          : config.cells;
      assert.ok(cells.length > 0, `${provider} must verify at least one supported native cell`);
      for (const cell of cells) {
        const fixture = mkdtempSync(join(tmpdir(), "sytui-native-outputs-"));
        const packageRoot = join(fixture, "packages/sytui-host-node");
        const output = join(packageRoot, "dist/native");
        mkdirSync(output, { recursive: true });
        writeFileSync(join(packageRoot, "native-artifacts.json"), JSON.stringify(config));
        const artifact = join(packageRoot, cell.artifact);
        for (const path of [
          artifact,
          `${artifact}.provenance.json`,
          `${artifact}.sha256`,
          join(output, "checksums.json"),
          join(output, "provenance.json"),
          ...(cell.id === "darwin-arm64" ? [join(output, "provenance-attestation.json")] : []),
        ]) {
          writeFileSync(path, "fixture\n");
        }
        writeFileSync(join(output, "manifest.json"), JSON.stringify({ cell: cell.id }, null, 2));
        const verify = () =>
          spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", shell], {
            cwd: fixture,
            encoding: "utf8",
            env: { ...process.env, CELL: cell.id },
          });
        try {
          const accepted = verify();
          assert.equal(accepted.status, 0, `${provider}/${cell.id}: ${accepted.stderr}`);
          const unexpected = join(output, "sytui-napi-unexpected.node");
          writeFileSync(unexpected, "unexpected\n");
          assert.notEqual(verify().status, 0, "an extra native artifact must fail");
          rmSync(unexpected);
          rmSync(artifact);
          assert.notEqual(verify().status, 0, "a missing canonical artifact must fail");
        } finally {
          rmSync(fixture, { recursive: true, force: true });
        }
      }
    }
  },
);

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

function assertHostedCheckJobActIsolation(checkJob) {
  const steps = checkJob.split(/(?=^ {6}- )/mu);
  const hosted = steps.filter((step) =>
    step.startsWith("      - name: Provision hosted GNU producer closure\n"),
  );
  assert.equal(hosted.length, 1, "exactly one hosted provisioning step must be present");
  assert.match(
    hosted[0],
    /^      - name: Provision hosted GNU producer closure\r?\n        if: \$\{\{ env\.ACT != 'true' \}\}/mu,
    "hosted provisioning must immediately exclude ACT",
  );
  const local = steps.filter((step) =>
    step.startsWith("      - name: Verify local GNU producer closure\n"),
  );
  assert.equal(local.length, 1, "local GNU verifier must remain separate");
  assert.doesNotMatch(local[0], /\bdocker\b/iu);
  assert.doesNotMatch(steps.filter((step) => step !== hosted[0]).join("\n"), /\bdocker\b/iu);
  return hosted[0];
}

function hostedStepShell(step) {
  const lines = step.split(/\r?\n/u);
  const runIndex = lines.findIndex((line) => line.trim() === "run: |");
  assert.notEqual(runIndex, -1, "hosted GNU closure step must have a shell body");
  const shellLines = [];
  for (const line of lines.slice(runIndex + 1)) {
    if (line.length > 0 && !line.startsWith("          ")) break;
    shellLines.push(line.length === 0 ? "" : line.slice(10));
  }
  return shellLines.join("\n");
}

function selectorProgramFromShell(shell) {
  const source = shell.match(/node -e '\n([\s\S]*?)\n\s*'/u)?.[1];
  assert.ok(source, "archive-path selector must be an inline Node program");
  assert.match(source, /gnuTargetConfigurations\[process\.env\.TARGET\]/u);
  assert.match(source, /Array\.isArray\(paths\)/u);
  assert.match(source, /paths\.length === 0/u);
  assert.match(source, /paths\.some/u);
  assert.match(source, /process\.stdout\.write\(paths\.join\("\\n"\)\)/u);
  assert.ok(shell.includes(')" || exit "$?"'), "selector failure status must be propagated");
  assert.ok(shell.includes("PRODUCER_PATH_LIST//[[:space:]]/}"));
  assert.match(shell, /while IFS= read -r path;/u);
  assert.match(shell, /done <<< "\$PRODUCER_PATH_LIST"/u);
  return source;
}

function writeSelectorManifest(path, target, archivePaths) {
  writeFileSync(
    path,
    JSON.stringify({
      build: {
        cargo: {
          gnuTargetConfigurations: { [target]: { producer: { archivePaths } } },
        },
      },
    }),
  );
}

void test("guards Docker across every check-job step for ACT", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const checkJob = workflow.match(/\n  check:\n([\s\S]*?)(?=\n  docs:\n)/u)?.[1];
  assert.ok(checkJob);
  const hostedStep = assertHostedCheckJobActIsolation(checkJob);
  const guardLine = "        if: ${{ env.ACT != 'true' }}\n";
  const withoutGuard = checkJob.replace(guardLine, "");
  assert.notEqual(withoutGuard, checkJob);
  assert.throws(() => assertHostedCheckJobActIsolation(withoutGuard), assert.AssertionError);
  assert.throws(
    () =>
      assertHostedCheckJobActIsolation(checkJob.replace("env.ACT != 'true'", "env.ACT == 'true'")),
    assert.AssertionError,
  );
  for (const addedStep of [
    "\n      - name: extra\n        run: docker pull image\n",
    "\n      - run: docker run image\n",
    "\n      - run: echo '${{ env.ACT != 'true' }}'; docker cp image\n",
    `\n${hostedStep}`,
  ]) {
    assert.throws(
      () => assertHostedCheckJobActIsolation(`${checkJob}${addedStep}`),
      assert.AssertionError,
    );
  }
});

void test(
  "rejects invalid GNU archive-path manifests before selector output",
  { skip: process.platform === "win32" },
  () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const checkJob = workflow.match(/\n  check:\n([\s\S]*?)(?=\n  docs:\n)/u)?.[1];
    assert.ok(checkJob);
    const target = "x86_64-unknown-linux-gnu";
    const schema = JSON.parse(
      readFileSync(join(ROOT, "packages/sytui-host-node/native-provenance-schema.json"), "utf8"),
    );
    const producer = schema.build.cargo.gnuTargetConfigurations[target].producer;
    const selector = selectorProgramFromShell(
      hostedStepShell(assertHostedCheckJobActIsolation(checkJob)),
    );
    const fixture = mkdtempSync(join(tmpdir(), "sytui-gnu-selector-"));
    try {
      const schemaPath = join(fixture, "packages/sytui-host-node/native-provenance-schema.json");
      mkdirSync(dirname(schemaPath), { recursive: true });
      const runSelector = (archivePaths) => {
        writeSelectorManifest(schemaPath, target, archivePaths);
        return spawnSync(process.execPath, ["-e", selector], {
          cwd: fixture,
          encoding: "utf8",
          env: { ...process.env, TARGET: target },
          timeout: 3000,
        });
      };
      const selected = runSelector(producer.archivePaths);
      assert.equal(selected.status, 0, selected.stderr);
      assert.equal(selected.stdout, producer.archivePaths.join("\n"));
      for (const invalidPaths of [
        [],
        [...producer.archivePaths, ""],
        [...producer.archivePaths, " \t "],
        [...producer.archivePaths, "invalid\r\npath"],
      ]) {
        const invalid = runSelector(invalidPaths);
        assert.equal(invalid.status, 1, invalid.stderr);
        assert.equal(invalid.stdout, "");
        assert.match(invalid.stderr, /invalid GNU producer archive path list/u);
      }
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
    const step = assertHostedCheckJobActIsolation(checkJob);
    const stepIndex = checkJob.indexOf(step);
    assert.ok(
      stepIndex < checkJob.indexOf("      - name: Install dependencies"),
      "hosted GNU closure must be authenticated before installing check dependencies",
    );
    assert.ok(
      stepIndex < checkJob.indexOf("      - name: Run checks"),
      "hosted GNU closure must be authenticated before running checks",
    );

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

    const shell = hostedStepShell(step);
    selectorProgramFromShell(shell);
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
      const schemaPath = join(fixture, "packages/sytui-host-node/native-provenance-schema.json");
      const dockerCalls = join(fixture, "docker-calls");
      const authSource = join(fixture, "auth-source");
      const selectorOutput = join(fixture, "selector-output");
      mkdirSync(fakeBin);
      mkdirSync(archiveRoot);
      mkdirSync(dirname(schemaPath), { recursive: true });
      writeFileSync(githubEnv, "");
      writeSelectorManifest(schemaPath, target, producer.archivePaths);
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
        '  export) test "$2" = "fixture-container"; if [ "${EXPORT_FAIL-0}" = "1" ]; then exit 48; fi; cat "$ARCHIVE" ;;',
        '  rm) if [ "${2-}" = "-f" ]; then test "${3-}" = "fixture-container"; else test "${2-}" = "fixture-container"; fi ;;',
        "  *) exit 96 ;;",
        "esac",
      ].join("\n");
      writeFileSync(join(fakeBin, "docker"), `${dockerStub}\n`);
      chmodSync(join(fakeBin, "docker"), 0o755);

      const nodeStub = [
        "#!/bin/sh",
        "set -eu",
        'if [ "${1-}" = "-e" ]; then',
        '  if selector_output=$("$REAL_NODE" "$@"); then selector_status=0; else selector_status=$?; fi',
        '  case "${SELECTOR_MODE-healthy}" in',
        '    healthy) printf "%s" "$selector_output"; exit "$selector_status" ;;',
        '    failure-with-output) printf "%s" "$selector_output" > "$SELECTOR_OUTPUT"; printf "%s" "$selector_output"; exit 47 ;;',
        "    empty) exit 0 ;;",
        '    newline) printf "\\n"; exit 0 ;;',
        '    whitespace) printf " \\t\\n"; exit 0 ;;',
        "    *) exit 97 ;;",
        "  esac",
        "fi",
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

      const runProvision = ({
        selectorMode = "healthy",
        authFails = false,
        exportFails = false,
      } = {}) =>
        spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", shell], {
          cwd: fixture,
          encoding: "utf8",
          timeout: 5000,
          env: {
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
            REAL_NODE: process.execPath,
            RUNNER_TEMP: fixture,
            GITHUB_ENV: githubEnv,
            PRODUCER_IMAGE: producer.image,
            SYTUI_GNU_TOOLCHAIN_ROOT: toolchainRoot,
            SYTUI_GNU_MACHINE: producer.machine,
            TARGET: target,
            EXPECTED_IMAGE: producer.image,
            ARCHIVE: archive,
            DOCKER_CALLS: dockerCalls,
            AUTH_SOURCE: authSource,
            SELECTOR_OUTPUT: selectorOutput,
            SELECTOR_MODE: selectorMode,
            AUTH_FAIL: authFails ? "1" : "0",
            EXPORT_FAIL: exportFails ? "1" : "0",
          },
        });

      const reset = () => {
        writeFileSync(githubEnv, "");
        writeFileSync(dockerCalls, "");
        rmSync(toolchainRoot, { force: true, recursive: true });
        rmSync(authSource, { force: true });
        rmSync(selectorOutput, { force: true });
      };
      const readCalls = () => {
        const calls = readFileSync(dockerCalls, "utf8").trimEnd();
        return calls === "" ? [] : calls.split(/\r?\n/u);
      };
      const beforeExport = [
        `pull ${producer.image}`,
        `create ${producer.image}`,
        "rm -f fixture-container",
      ];

      reset();
      const result = runProvision();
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
      assert.deepEqual(readCalls(), [
        `pull ${producer.image}`,
        `create ${producer.image}`,
        "export fixture-container",
        "rm fixture-container",
      ]);

      for (const selectorMode of ["failure-with-output", "empty", "newline", "whitespace"]) {
        reset();
        const failedSelection = runProvision({ selectorMode });
        assert.notEqual(failedSelection.status, 0, `${selectorMode} selector output must fail`);
        if (selectorMode === "failure-with-output") {
          assert.equal(readFileSync(selectorOutput, "utf8"), producer.archivePaths.join("\n"));
        }
        assert.deepEqual(readCalls(), beforeExport);
        assert.equal(existsSync(authSource), false);
        assert.equal(readFileSync(githubEnv, "utf8"), "");
      }

      reset();
      const failedExport = runProvision({ exportFails: true });
      assert.notEqual(failedExport.status, 0, "export failure must fail the step");
      assert.deepEqual(readCalls(), [
        `pull ${producer.image}`,
        `create ${producer.image}`,
        "export fixture-container",
        "rm -f fixture-container",
      ]);
      assert.equal(existsSync(authSource), false);
      assert.equal(readFileSync(githubEnv, "utf8"), "");

      reset();
      const failedAuthentication = runProvision({ authFails: true });
      assert.notEqual(
        failedAuthentication.status,
        0,
        "failed closure authentication must fail the step",
      );
      assert.deepEqual(readCalls(), [
        `pull ${producer.image}`,
        `create ${producer.image}`,
        "export fixture-container",
        "rm fixture-container",
      ]);
      assert.match(readFileSync(authSource, "utf8"), /authenticateGnuProducerClosure/u);
      assert.equal(readFileSync(githubEnv, "utf8"), "");
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);
