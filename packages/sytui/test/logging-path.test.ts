import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendLogRecord, defaultLogDirectory } from "../src/core/logging.ts";

const directories: string[] = [];

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "sytui-logging-path-"));
  directories.push(directory);
  return directory;
}

describe("diagnostic log file", () => {
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  // The native logger asserts the same four cases, so both write one default file.
  it("defaults to the user's own state directory", () => {
    expect(defaultLogDirectory("/xdg", "/home/ada", "linux")).toBe("/xdg/sytui");
    expect(defaultLogDirectory("", "/home/ada", "linux")).toBe("/home/ada/.local/state/sytui");
    expect(defaultLogDirectory(undefined, "/home/ada", "darwin")).toBe(
      "/home/ada/Library/Logs/sytui",
    );
    expect(defaultLogDirectory(undefined, "", "linux")).toBeNull();
    expect(defaultLogDirectory(undefined, "", "win32", "/local")).toBe("/local/sytui/logs");
  });

  it.skipIf(process.platform === "win32")(
    "refuses a link at the log path and leaves its target untouched",
    () => {
      const directory = scratch();
      const target = join(directory, "victim.txt");
      writeFileSync(target, "kept");
      const link = join(directory, "sytui-1.jsonl");
      symlinkSync(target, link);

      expect(appendLogRecord(link, "info", "sytui.test", {})).toBeInstanceOf(Error);
      expect(readFileSync(target, "utf8")).toBe("kept");
    },
  );

  it.skipIf(process.platform === "win32")("appends to a file only its owner can read", () => {
    const file = join(scratch(), "sytui-2.jsonl");

    expect(appendLogRecord(file, "info", "sytui.first", {})).toBeNull();
    expect(appendLogRecord(file, "info", "sytui.second", {})).toBeNull();

    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('"event":"sytui.first"');
    expect(lines[1]).toContain('"event":"sytui.second"');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
