import { readdirSync, readFileSync } from "node:fs";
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
  // A function component takes its props on a call, a class component on construction.
  const [signature] =
    type === undefined
      ? []
      : [SignatureKind.Call, SignatureKind.Construct].flatMap((kind) =>
          checker.getSignaturesOfType(type, kind),
        );
  const props = signature === undefined ? undefined : checker.getParameterType(signature, 0);
  if (props === undefined) throw new Error(`${folder} does not export a component ${name}`);
  return new Set(checker.getPropertiesOfType(props).map((property) => property.name));
}

/**
 * Props nearly every component takes, which a page need not list, and `onClick`, which is declared
 * only so that its type error names `onPress`.
 */
const SHARED =
  /^(?:id|ref|slot|style|className|children|autoFocus|excludeFromTabOrder|role|onClick)$|^aria-|^on(?:Press|Hover|Focus|Blur|KeyDown|KeyUp)/u;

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
    const listed = new Set(doc.props.map(({ name }) => name));
    const missing = [...own].filter((name) => !SHARED.test(name) && !listed.has(name));
    return { file, props: doc.props, missing, undeclared: undeclared.map(({ name }) => name) };
  }),
);
api.close();

describe("component docs", () => {
  it.each(cases)("$file documents its component's own props", ({ props, missing, undeclared }) => {
    const undescribed = props.filter(({ description }) => description.trim() === "");
    expect(undeclared).toEqual([]);
    expect(missing).toEqual([]);
    expect(undescribed).toEqual([]);
  });
});

const read = (path: string): string => readFileSync(join(PACKAGE, path), "utf8");

/** The events HTML elements declare that `guide` does not name. */
function unnamedEvents(guide: string): (string | undefined)[] {
  const events = read("src/html-elements.ts").matchAll(/readonly (on[A-Z]\w+)\??:/gu);
  // `onAction` is declared, but nothing calls it on an HTML element, so the guide does not offer it.
  return [...events]
    .map((match) => match[1])
    .filter((event) => event !== "onAction" && !guide.includes(`\`${event}\``));
}

describe("HTML element docs", () => {
  it("the API guide names every event an element takes", () => {
    expect(unnamedEvents(read("../../docs/guides/api.md"))).toEqual([]);
  });
});
