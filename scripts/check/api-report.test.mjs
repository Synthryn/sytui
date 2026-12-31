import assert from "node:assert/strict";
import test from "node:test";
import { apiReport } from "./api-report.mjs";

const report = (files) =>
  apiReport([["pkg", "dist/index.d.ts", "src/index.ts"]], (path) => {
    const source = files[path];
    if (source === undefined) throw new Error(`no file ${path}`);
    return source;
  });

const files = (overrides = {}) => ({
  "src/index.ts": "/**\n * @packageDocumentation\n * @public\n */\n",
  "dist/index.d.ts":
    'export * from "./button.ts";\nexport type { Size as ButtonSize } from "./size.ts";\n',
  "dist/button.d.ts": [
    'import type { Size } from "./size.ts";',
    "interface Base {\n    id?: string;\n}",
    "/** A button. */",
    "export interface ButtonProps extends Base {\n    /** How big. */\n    size?: Size;\n}",
    "export declare function Button(props: ButtonProps): null;",
  ].join("\n"),
  "dist/size.d.ts": 'export type Size = "small" | "large";\n',
  ...overrides,
});

void test("a change of any declaration an export mentions changes the report", () => {
  const before = report(files());
  assert.match(before, /^ButtonSize: Size$/mu);
  for (const [path, from, to] of [
    ["dist/button.d.ts", "id?: string", "id?: number"],
    ["dist/button.d.ts", "size?: Size", "size: Size"],
    ["dist/size.d.ts", ' | "large"', ""],
  ]) {
    const source = files()[path];
    assert.notEqual(report(files({ [path]: source.replace(from, to) })), before, to);
  }
});

void test("comments leave the report alone, except that a deprecation is marked", () => {
  const source = files()["dist/button.d.ts"];
  const reworded = source.replace("How big.", "Its height.").replace("A button.", "Press it.");
  assert.equal(report(files({ "dist/button.d.ts": reworded })), report(files()));
  const deprecated = source.replace("How big.", "@deprecated Use `scale`.");
  assert.match(report(files({ "dist/button.d.ts": deprecated })), /@deprecated \*\/\s+size\?/u);
});

void test("moving a declaration to another file changes nothing", () => {
  const moved = {
    "dist/index.d.ts": files()["dist/index.d.ts"].replace("./size.ts", "./scale.ts"),
    "dist/button.d.ts": files()["dist/button.d.ts"].replace("./size.ts", "./scale.ts"),
    "dist/scale.d.ts": files()["dist/size.d.ts"],
  };
  assert.equal(report(files(moved)), report(files()));
});

void test("an entry point states its release level, and an export that differs is named with its own", () => {
  assert.throws(
    () => report(files({ "src/index.ts": "/** A package. */\n" })),
    /pkg: no release level/u,
  );
  assert.match(report(files()), /^## pkg \(@public\)$/mu);
  const marked = files()["dist/button.d.ts"].replace(
    "export declare function Button",
    "/** @beta */\nexport declare function Button",
  );
  assert.match(report(files({ "dist/button.d.ts": marked })), /^Button @beta$/mu);
});
