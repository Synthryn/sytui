import { describe, expect, it } from "vitest";

import {
  compileKeymap,
  formatKeySequence,
  parseKeySequence,
} from "../../src/core/interaction-keymap-authoring.ts";
import { formatKeySignature } from "../../src/core/interaction-keymap.ts";
import {
  keySignature,
  normalizeKeyStroke,
} from "../../src/core/interaction-commands-normalization.ts";
import { parseKeyChord, matchesKeyChord } from "../../src/profile/options.ts";
import { validateConfig } from "../../src/config/validate.ts";

describe("Super in key chords", () => {
  it("parses super+shift+p into canonical modifier order", () => {
    expect(parseKeySequence("super+shift+p")).toMatchObject({
      ok: true,
      value: [{ key: "p", modifiers: ["shift", "super"] }],
    });
    expect(parseKeySequence("ctrl+alt+shift+meta+super+p")).toMatchObject({
      ok: true,
      value: [{ key: "p", modifiers: ["control", "alt", "shift", "meta", "super"] }],
    });
  });

  it.each(["cmd", "command", "super"])("reads %s as Super, not Meta", (name) => {
    expect(parseKeySequence(`${name}+k`)).toMatchObject({
      ok: true,
      value: [{ key: "k", modifiers: ["super"] }],
    });
    const stroke = { key: "k", modifiers: ["meta" as const] };
    Object.defineProperty(stroke.modifiers, 0, { value: name });
    expect(normalizeKeyStroke(stroke)).toMatchObject({ ok: true, value: { modifiers: ["super"] } });
  });

  it("keeps meta, and the portable mod alias, distinct from Super", () => {
    expect(parseKeySequence("meta+k")).toMatchObject({
      ok: true,
      value: [{ key: "k", modifiers: ["meta"] }],
    });
    expect(parseKeySequence("mod+k")).toMatchObject({
      ok: true,
      value: [{ key: "k", modifiers: ["meta"] }],
    });
  });

  it("rejects a repeated Super and names Super among the valid modifiers", () => {
    expect(parseKeySequence("super+cmd+k")).toMatchObject({ ok: false });
    expect(parseKeySequence("hyper+k")).toMatchObject({
      ok: false,
      error: { expected: [expect.stringContaining("super")] },
    });
  });

  it("formats Super in legends and signatures", () => {
    const parsed = [{ key: "p", modifiers: ["shift", "super"] as const }];
    expect(formatKeySequence(parsed)).toMatchObject({ ok: true, value: "Shift+Super+P" });
    expect(keySignature(parsed)).toEqual({ ok: true, value: "shift+super+p" });
    expect(formatKeySignature("shift+super+p")).toBe("Shift+Super+P");
  });

  it("compiles a Super route as distinct from the same Meta route", () => {
    const compiled = compileKeymap([
      { id: "palette.open", title: "open palette", source: "application", keys: "super+shift+p" },
      { id: "palette.meta", title: "meta palette", source: "application", keys: "meta+shift+p" },
    ]);
    expect(compiled).toMatchObject({ ok: true });
  });

  it("parses Super in a profile overlay chord and matches only a held Super", () => {
    const chord = parseKeyChord("super+shift+p");
    expect(chord).toMatchObject({ super: true, shift: true, meta: false });
    expect(matchesKeyChord(chord, "p", ["super", "shift"])).toBe(true);
    expect(matchesKeyChord(chord, "p", ["meta", "shift"])).toBe(false);
    expect(matchesKeyChord(chord, "p", ["shift"])).toBe(false);
    expect(parseKeyChord("cmd+k")).toMatchObject({ super: true, meta: false });
  });

  it("accepts a Super chord as a configured overlay key", () => {
    expect(validateConfig({ profile: { overlayKey: "super+shift+p" } })).toEqual({
      profile: { overlayKey: "super+shift+p" },
    });
  });
});
