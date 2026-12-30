import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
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
 * Every prop of the component `name` exported from a module of `folder`, resolved through the type
 * of its first parameter, so inherited props (`className`, `children`) count.
 */
function declaredProps(folder: string, name: string): ReadonlySet<string> {
  if (project === undefined) throw new Error("tsconfig.json opened no project");
  const { checker, program } = project;
  // `index.ts` exports aliases, whose types are not the component's.
  const files = readdirSync(folder).filter((file) => file.endsWith(".ts") && file !== "index.ts");
  const component = files
    .flatMap((file) => {
      const source = program.getSourceFile(join(folder, file));
      const module = source === undefined ? undefined : checker.getSymbolAtLocation(source);
      return module === undefined ? [] : checker.getExportsOfModule(module);
    })
    .find((symbol) => symbol.name === name);
  const type = component === undefined ? undefined : checker.getTypeOfSymbol(component);
  const [signature] =
    type === undefined ? [] : checker.getSignaturesOfType(type, SignatureKind.Call);
  const props = signature === undefined ? undefined : checker.getParameterType(signature, 0);
  if (props === undefined) throw new Error(`${folder} does not export a component ${name}`);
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
    const folder = join(PACKAGE, "src/components", dirname(file));
    const own = declaredProps(folder, doc.name);
    // "On SidebarProvider: …" describes a prop of that part.
    const undeclared = doc.props.filter(({ name, description }) => {
      const part = /^On (\w+):/u.exec(description)?.[1];
      return !(part === undefined ? own : declaredProps(folder, part)).has(name);
    });
    return { file, props: doc.props, undeclared: undeclared.map(({ name }) => name) };
  }),
);
api.close();

describe("component docs", () => {
  it.each(cases)("$file documents only props its component declares", ({ props, undeclared }) => {
    const undescribed = props.filter(({ description }) => description.trim() === "");
    expect(undeclared).toEqual([]);
    expect(undescribed).toEqual([]);
  });
});
