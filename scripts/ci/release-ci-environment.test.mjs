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
import { join, resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "../..");

void test(
  "native workflow output checks accept only the canonical cell artifact",
  {
    skip: process.platform === "win32",
  },
  () => {
    const config = JSON.parse(
      readFileSync(join(ROOT, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
    );
    for (const provider of [".forgejo"]) {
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
    const workflow = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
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
      "SYTUI_GNU_TOOLCHAIN_ROOT: /opt/sytui-gnu-toolchain",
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

void test("authenticates the preinstalled GNU x64 closure before dependencies in native-building jobs", () => {
  const workflow = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  assert.doesNotMatch(workflow, /\bdocker\b/iu, "hosted jobs must not provision through Docker");
  for (const job of ["check", "docs", "native-artifacts"]) {
    const body = workflow.match(
      new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z-]+:\\n|(?![\\s\\S]))`, "u"),
    )?.[1];
    assert.ok(body, `${job} job must exist`);
    const step = "      - name: Authenticate GNU producer closure\n";
    assert.equal(body.split(step).length - 1, 1, `${job} must authenticate the closure once`);
    assert.ok(
      body.indexOf(step) < body.indexOf("      - name: Install"),
      `${job} must authenticate the closure before installing dependencies`,
    );
    assert.match(
      body,
      /test "\$SYTUI_GNU_TOOLCHAIN_ROOT" = \/opt\/sytui-gnu-toolchain[\s\S]*authenticateGnuProducerClosure\(\{ target: "x86_64-unknown-linux-gnu" \}\)/u,
    );
  }
});
