import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { API, SignatureKind } from "typescript/unstable/sync";
import { describe, expect, it } from "vitest";
import type { ComponentDoc } from "../../../../showcase/src/docs/shared/doc.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DOCS = fileURLToPath(new URL("../../../../showcase/src/docs/", import.meta.url));

// One compiler server for every component: each spawns a native process with dozens of threads.
const api = new API({ cwd: PACKAGE });
const project = api.updateSnapshot({ openProject: "tsconfig.json" }).getProjects()[0];

/**
 * Every prop of the component `name` exported from `file`, resolved through the type of its first
 * parameter, so inherited props (`className`, `children`) count.
 */
function declaredProps(file: string, name: string): ReadonlySet<string> {
  if (project === undefined) throw new Error("tsconfig.json opened no project");
  const { checker, program } = project;
  const source = program.getSourceFile(file);
  const module = source === undefined ? undefined : checker.getSymbolAtLocation(source);
  const exported = module === undefined ? [] : checker.getExportsOfModule(module);
  const component = exported.find((symbol) => symbol.name === name);
  const type = component === undefined ? undefined : checker.getTypeOfSymbol(component);
  const [signature] =
    type === undefined ? [] : checker.getSignaturesOfType(type, SignatureKind.Call);
  const props = signature === undefined ? undefined : checker.getParameterType(signature, 0);
  if (props === undefined) throw new Error(`${file} does not export a component ${name}`);
  return new Set(checker.getPropertiesOfType(props).map((property) => property.name));
}

function isDocModule(module: unknown): module is { default: ComponentDoc } {
  return typeof module === "object" && module !== null && "default" in module;
}

const docFiles = readdirSync(DOCS, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".doc.tsx"))
  .toSorted();

// Loading the docs and the compiler's project takes seconds on a busy machine, so both happen at
// collection and the tests only compare.
const cases = await Promise.all(
  docFiles.map(async (file) => {
    // The module list is read from disk, so the specifier cannot be static.
    const module: unknown = await import(join(DOCS, file));
    if (!isDocModule(module)) throw new Error(`${file} has no default export`);
    const doc = module.default;
    const source = join(PACKAGE, "src/components", file.replace(/\.doc\.tsx$/u, ".ts"));
    return { file, props: doc.props, declared: declaredProps(source, doc.name) };
  }),
);
api.close();

describe("component docs", () => {
  it.each(cases)("$file documents only props its component declares", ({ props, declared }) => {
    const undeclared = props.filter(({ name }) => !declared.has(name)).map(({ name }) => name);
    const undescribed = props.filter(({ description }) => description.trim() === "");
    expect(undeclared).toEqual([]);
    expect(undescribed).toEqual([]);
  });
});
