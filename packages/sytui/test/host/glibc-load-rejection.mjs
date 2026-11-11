import assert from "node:assert/strict";

import { loadNativeBinding } from "../../dist/host/index.js";

const report = process.report;
assert.ok(report, "Node did not expose process.report");

const originalGetReport = report.getReport.bind(report);
const originalDlopen = process.dlopen.bind(process);
let dlopenCalled = false;
report.getReport = () => ({ header: { glibcVersionRuntime: "2.27" } });
process.dlopen = () => {
  dlopenCalled = true;
  throw new Error("native load sentinel invoked");
};

try {
  assert.throws(
    () => loadNativeBinding(),
    (error) =>
      error?.code === "SYTUI_NATIVE_PLATFORM_UNSUPPORTED" &&
      error.message ===
        "SYTUI_NATIVE_PLATFORM_UNSUPPORTED: host GLIBC_2.27 is older than the supported GLIBC_2.28 baseline; use a host with glibc 2.28 or newer",
  );
  assert.equal(dlopenCalled, false, "older-host rejection ran after process.dlopen");
} finally {
  report.getReport = originalGetReport;
  process.dlopen = originalDlopen;
}

process.stdout.write("native GLIBC rejection preceded process.dlopen\n");
