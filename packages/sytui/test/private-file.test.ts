import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  chmodSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writePrivateFile } from "../src/runtime/private-file.ts";

describe.skipIf(process.platform === "win32")("writePrivateFile", () => {
  const directories: string[] = [];

  function scratch(): string {
    const directory = mkdtempSync(join(tmpdir(), "sytui-private-"));
    directories.push(directory);
    return directory;
  }

  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  it("does not write through a link planted where its temporary file would go", () => {
    const directory = scratch();
    const target = join(scratch(), "victim");
    writeFileSync(target, "untouched");
    const file = join(directory, "cache.json");
    symlinkSync(target, `${file}.${process.pid}.tmp`);

    writePrivateFile(file, "body");

    expect(readFileSync(target, "utf8")).toBe("untouched");
    expect(readFileSync(file, "utf8")).toBe("body");
  });

  it("writes no file into a folder others can write", () => {
    const directory = scratch();
    chmodSync(directory, 0o777);
    const file = join(directory, "cache.json");

    expect(() => writePrivateFile(file, "body")).toThrow("not this user's alone");
    expect(existsSync(file)).toBe(false);
  });
});
