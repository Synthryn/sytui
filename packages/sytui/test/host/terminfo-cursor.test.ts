import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { terminfoAddressesCursor } from "../../src/host/terminfo-cursor.ts";
import { compiledTerminfo } from "./terminfo-fixture.ts";

const root = mkdtempSync(join(tmpdir(), "sytui-terminfo-search-"));

function install(directory: string, bucket: string, name: string, withCup: boolean): void {
  mkdirSync(join(root, directory, bucket), { recursive: true });
  writeFileSync(join(root, directory, bucket, name), compiledTerminfo(withCup));
}

describe("terminfo cursor addressing lookup", () => {
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("finds an entry in ~/.terminfo, by letter or by hex bucket", () => {
    install("home/.terminfo", "w", "weztermish", true);
    install("home/.terminfo", "72", "rexish", true);
    const home = join(root, "home");

    expect(terminfoAddressesCursor("weztermish", {}, home)).toBe(true);
    expect(terminfoAddressesCursor("rexish", {}, home)).toBe(true);
  });

  it("searches TERMINFO and TERMINFO_DIRS", () => {
    install("custom", "f", "footish", true);
    install("extra", "g", "ghosttyish", true);

    expect(terminfoAddressesCursor("footish", { TERMINFO: join(root, "custom") }, "")).toBe(true);
    expect(
      terminfoAddressesCursor("ghosttyish", { TERMINFO_DIRS: `:${join(root, "extra")}` }, ""),
    ).toBe(true);
  });

  it("rejects entries without cup, missing entries and unsafe names", () => {
    install("home2/.terminfo", "d", "dumbish", false);
    const home = join(root, "home2");

    expect(terminfoAddressesCursor("dumbish", {}, home)).toBe(false);
    expect(terminfoAddressesCursor("absent-terminal", {}, home)).toBe(false);
    expect(terminfoAddressesCursor("../../etc/passwd", {}, home)).toBe(false);
  });
});
