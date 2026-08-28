import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = new URL("../src/", import.meta.url);

const REMOVED_MODULES = Object.freeze([
  "cell-text.ts",
  "input-line-break.ts",
  "layout-solver-errors.ts",
  "layout-solver-math.ts",
  "layout-solver-types.ts",
  "layout-solver-validation.ts",
  "layout-solver.ts",
  "layout.ts",
  "line-break-grapheme.ts",
  "line-break-rules.ts",
  "line-break-types.ts",
  "line-break.ts",
  "render-pipeline-cache.ts",
  "render-pipeline-reuse.ts",
  "unicode-class.ts",
  "unicode-data.ts",
  "unicode-grapheme.ts",
  "unicode-input.ts",
  "unicode-render.ts",
  "unicode-segmentation.ts",
  "unicode-types.ts",
  "unicode-width.ts",
  "unicode.ts",
] as const);
const REMOVED_EXPORTS = Object.freeze([
  "analyzeLineBreaks",
  "auto",
  "cellWidth",
  "createSceneRenderCache",
  "fixed",
  "flex",
  "getUnicodeProfile",
  "inputLineBreakLength",
  "inputLineRanges",
  "LINE_BREAK_PROFILE",
  "percent",
  "renderUnicode",
  "segmentUnicode",
  "solveLayout",
  "truncateGraphemes",
  "truncateToCells",
  "UNICODE_PROFILES",
  "wrapLineBreaks",
  "wrapToCells",
] as const);
const NATIVE_SURFACE_MODULES = Object.freeze([
  "custom-surface.ts",
  "custom-surface-admission.ts",
  "custom-surface-native.ts",
] as const);

function sourceText(fileName: string): string {
  return readFileSync(new URL(fileName, SOURCE_ROOT), "utf8");
}

function sourceFiles(directory: URL): readonly URL[] {
  return readdirSync(directory, { withFileTypes: true })
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const entryUrl = new URL(entry.name, directory);
      if (entry.isDirectory()) return sourceFiles(new URL(`${entry.name}/`, directory));
      return entry.isFile() && entry.name.endsWith(".ts") ? [entryUrl] : [];
    });
}

function allSourceText(): string {
  return sourceFiles(SOURCE_ROOT)
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

function removedModulePattern(moduleName: string): RegExp {
  const stem = moduleName.slice(0, -3).replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?:[./"'\\s])${stem}(?:\\.ts)?(?=$|[./"'\\s);,])`, "u");
}

describe("native layout and text engine removal", () => {
  it("leaves no deleted TypeScript engine modules in core", () => {
    for (const moduleName of REMOVED_MODULES) {
      expect(existsSync(new URL(`../src/${moduleName}`, import.meta.url))).toBe(false);
    }
  });

  it("leaves no imports or references to deleted modules in core source", () => {
    const coreSource = allSourceText();
    for (const moduleName of REMOVED_MODULES) {
      expect(removedModulePattern(moduleName).test(coreSource)).toBe(false);
    }
  });

  it("keeps removed layout and text APIs out of the public source exports", () => {
    const publicApi = sourceText("public-api.ts");
    for (const exportName of REMOVED_EXPORTS) {
      expect(publicApi).not.toMatch(new RegExp(`\\b${exportName}\\b`, "u"));
    }
    for (const moduleName of REMOVED_MODULES) {
      expect(publicApi).not.toContain(`./${moduleName}`);
    }
  });

  it("keeps custom-surface admission on the semantic/native boundary", () => {
    const seam = NATIVE_SURFACE_MODULES.map(sourceText).join("\n");
    const hostSeam = readFileSync(
      new URL("../../sytui-host-node/src/custom-surface.ts", import.meta.url),
      "utf8",
    );
    expect(seam).toContain("CustomSurfaceRenderDescriptor");
    expect(seam).not.toContain("CustomSurfaceNativeAdmission");
    expect(seam).not.toContain("nativeAdmission");
    expect(hostSeam).toContain("admitNativeCustomSurfaceReceipt");
    expect(hostSeam).toContain("renderNativeCustomSurface");
    expect(seam).not.toMatch(/from ["']\.\/(?:unicode|line-break|cell-text|layout)\.ts/u);
    expect(seam).not.toMatch(
      /(?:segmentUnicode|renderUnicode|cellWidth|wrapToCells|truncateToCells)/u,
    );
  });
});
