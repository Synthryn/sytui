import { readFileSync } from "node:fs";

import manifest from "./fixtures/tailwind-migration/manifest.json" with { type: "json" };
import { describe, expect, it } from "vitest";

interface TailwindFixture {
  readonly id: string;
  readonly file: string;
  readonly purpose: string;
  readonly classNameValues: readonly string[];
  readonly classTokens: readonly string[];
  readonly inlineStyleObjects: readonly string[];
  readonly inlineStyleStrings: readonly string[];
}

interface TailwindManifest {
  readonly revision: string;
  readonly source: string;
  readonly fixtures: readonly TailwindFixture[];
}

const fixtureManifest: TailwindManifest = manifest;
const fixtureRoot = new URL("./fixtures/tailwind-migration/", import.meta.url);

describe("Tailwind migration fixture corpus", () => {
  it("keeps the manifest and source files aligned without runtime rendering", () => {
    expect(fixtureManifest.revision).toBe("0.1");
    expect(fixtureManifest.fixtures).toHaveLength(6);

    const fixtureIds = fixtureManifest.fixtures.map((fixture) => fixture.id);
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);

    for (const fixture of fixtureManifest.fixtures) {
      const source = readFixture(fixture.file);
      const classNameValues = [...source.matchAll(/className="([^"]*)"/gu)].map(
        (match) => match[1],
      );
      expect(classNameValues, fixture.id).toEqual(fixture.classNameValues);
      expect([...new Set(classNameValues.flatMap((value) => value.split(/\s+/u)))]).toEqual(
        fixture.classTokens,
      );

      for (const styleObject of fixture.inlineStyleObjects) {
        expect(source, fixture.id).toContain(styleObject);
      }
      for (const styleString of fixture.inlineStyleStrings) {
        expect(source, fixture.id).toContain(`style="${styleString}"`);
      }
    }
  });

  it("covers responsive, state, arbitrary-value, and inline-style source forms", () => {
    const fixtureIds = fixtureManifest.fixtures.map((fixture) => fixture.id);
    expect(fixtureIds).toEqual([
      "responsive-card-profile",
      "dashboard-grid",
      "form",
      "prose-table",
      "modal",
      "arbitrary-values-and-inline-styles",
    ]);

    const source = fixtureManifest.fixtures.map((fixture) => readFixture(fixture.file)).join("\n");
    const classTokens = new Set(
      [...source.matchAll(/className="([^"]*)"/gu)].flatMap((match) => match[1].split(/\s+/u)),
    );
    for (const token of [
      "sm:max-w-2xl",
      "sm:grid-cols-2",
      "invalid:border-pink-500",
      "dark:prose-invert",
      "data-[state=open]:opacity-100",
      "w-[calc(100%-2rem)]",
      "[mask-type:luminance]",
      "before:content-['']",
    ]) {
      expect(classTokens.has(token), token).toBe(true);
    }
    expect(source).toContain("style={{");
    expect(source).toContain('color: "#f8fafc"');
    expect(source).toContain('style="border: 1px solid rgba(255,255,255,.24);');
  });

  it("uses only adapted SyTUI component tags while retaining source class tokens", () => {
    const source = fixtureManifest.fixtures.map((fixture) => readFixture(fixture.file)).join("\n");
    expect(source).not.toMatch(
      /<\/?(?:div|span|p|button|section|main|img|table|tr|td|form|label)\b/gu,
    );
    expect(source).toMatch(/<(?:view|text|input|overlay)\b/gu);
  });
});

function readFixture(file: string): string {
  return readFileSync(new URL(file, fixtureRoot), "utf8");
}
