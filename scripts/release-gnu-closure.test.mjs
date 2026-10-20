import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const NATIVE_PROVENANCE_SCHEMA = JSON.parse(
  readFileSync(join(ROOT, "packages/sytui-host-node/native-provenance-schema.json"), "utf8"),
);

void test("keeps the local ARM64 GNU producer closure offline", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const dockerfile = readFileSync(join(ROOT, "scripts/local-ci-runner.Dockerfile"), "utf8");
  const actrc = readFileSync(join(ROOT, ".actrc"), "utf8");
  const producer =
    NATIVE_PROVENANCE_SCHEMA.build.cargo.gnuTargetConfigurations["aarch64-unknown-linux-gnu"]
      .producer;
  assert.equal(producer.archivePaths.length, 46);
  assert.equal(producer.archivePaths[0], "lib");
  assert.equal(producer.archivePaths.at(-1), "usr/lib64/libbfd-2.30-128.el8_10.so");

  assert.match(
    dockerfile,
    new RegExp(
      `FROM --platform=linux/arm64 ${producer.image.replaceAll(".", "\\.")} AS sytui-gnu-producer`,
      "u",
    ),
  );
  assert.match(
    dockerfile,
    /ENV SYTUI_GNU_TOOLCHAIN_ROOT=\/opt\/sytui-gnu-toolchain \\\s+SYTUI_GNU_MACHINE=aarch64-redhat-linux/u,
  );
  for (const path of producer.archivePaths)
    assert.equal(dockerfile.includes(`/${path}`), true, path);
  const checkJob = workflow.match(/\n  check:\n([\s\S]*?)(?=\n  docs:\n)/u)?.[1];
  assert.ok(checkJob);
  const checkJobSteps = checkJob.split(/(?=^ {6}- )/mu);
  const hostedClosureSteps = checkJobSteps.filter((step) =>
    step.startsWith("      - name: Provision hosted GNU producer closure\n"),
  );
  assert.equal(hostedClosureSteps.length, 1);
  assert.match(
    hostedClosureSteps[0],
    /^      - name: Provision hosted GNU producer closure\r?\n        if: \$\{\{ env\.ACT != 'true' \}\}/mu,
  );
  assert.doesNotMatch(
    checkJobSteps.filter((step) => step !== hostedClosureSteps[0]).join("\n"),
    /\bdocker\b/iu,
  );
  const localClosureStep = checkJobSteps.find((step) =>
    step.startsWith("      - name: Verify local GNU producer closure\n"),
  );
  assert.ok(localClosureStep);
  assert.doesNotMatch(localClosureStep, /\bdocker\b/iu);
  assert.match(actrc, /--container-options --user 1000:1000/u);
  assert.match(actrc, /--container-daemon-socket -/u);
  assert.match(actrc, /--action-offline-mode/u);
});
