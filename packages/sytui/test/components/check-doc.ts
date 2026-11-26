import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { API, type Project, SignatureKind } from "typescript/unstable/sync";
import { afterAll, expect } from "vitest";
import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import {
  DEMO_REGION,
  type ComponentDoc,
  variantRegionStart,
} from "../../../../showcase/src/docs/shared/doc.ts";
import { DEFAULT_TOOLTIP_DELAY } from "../../src/components/tooltip/tooltip-trigger.ts";
import { mount, type Mounted } from "./support.ts";

const COLUMNS = [40, 80, 150] as const;
const ROWS = 12;

/** Rendering every demo at three widths plus interaction is real work; the 3-CPU CI runner needs more than vitest's 5 s. */
export const DOC_TIMEOUT = 60_000;

/** Whether any cell of the first frame holds a glyph or a background of its own. */
function paintsSomething(view: Mounted, columns: number): boolean {
  for (let row = 0; row < ROWS; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const cell = view.cellAt(row, column);
      if (cell.text.trim() !== "" || cell.background !== null) return true;
    }
  }
  return false;
}

/** The text between the region markers, as the showcase shows it. */
export function regionText(file: string, marker: string = DEMO_REGION.start): string {
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((line) => line.trim() === marker);
  const end = lines.findIndex((line, index) => index > start && line.trim() === DEMO_REGION.end);
  if (start === -1 || end === -1)
    throw new Error(`${file}: missing ${marker} / ${DEMO_REGION.end}`);
  return lines.slice(start + 1, end).join("\n");
}

function collect(instance: DirectInstance, into: Set<string>): void {
  for (const name of Object.keys(instance.props)) if (name.startsWith("data-")) into.add(name);
  for (const child of instance.children) collect(child, into);
}

function emitted(): Set<string> {
  const names = new Set<string>();
  for (const root of latestFocusHost()?.roots() ?? []) collect(root, names);
  return names;
}

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));

let compiler: { api: API; project: Project } | undefined;

/** One compiler server per test file, closed when the file ends: each `new API` spawns a native process with dozens of threads, so a pids-limited container cannot afford one per doc check nor one kept alive in every worker. */
function sharedProject(): Project {
  if (compiler === undefined) {
    const api = new API({ cwd: PACKAGE });
    afterAll(() => {
      api.close();
      compiler = undefined;
    });
    const project = api.updateSnapshot({ openProject: "tsconfig.json" }).getProjects()[0];
    if (project === undefined) {
      api.close();
      throw new Error("tsconfig.json opened no project");
    }
    compiler = { api, project };
  }
  return compiler.project;
}

/**
 * Every prop of the component `name` exported from `file`, resolved through the type of its first
 * parameter (TypeScript's checker), so inherited props (`className`, `children`) count and nothing
 * needs redeclaring.
 */
export function declaredProps(file: string, name: string): ReadonlySet<string> {
  const { checker, program } = sharedProject();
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

/** The only button on screen; null when there is none or several (a query for one throws on several). */
function soleButton(view: Mounted): ReturnType<Mounted["queryByRole"]> {
  try {
    return view.queryByRole("button");
  } catch {
    return null;
  }
}

/** The element holding `text`; null when none does or several do (a query for one throws on several). */
function textOnce(view: Mounted, text: string): ReturnType<Mounted["queryByText"]> {
  try {
    return view.queryByText(text, { exact: false });
  } catch {
    return null;
  }
}

/** The first control of a row of several; null when its text is short enough to match elsewhere too. */
function firstInRow(view: Mounted, line: string): ReturnType<Mounted["queryByText"]> {
  const [head, ...rest] = line.split(/\s{2,}/u);
  if (head === undefined || rest.length === 0) return null;
  return textOnce(view, head);
}

/** Reaches the states a static render does not show: focus (Tab), hover, a held pointer press over the first text, its release (a trigger opens its overlay) and the first button pressed. */
async function interact(view: Mounted, into: Set<string>, hoverDelay: number): Promise<void> {
  await view.user.keyboard("{Tab}");
  for (const name of emitted()) into.add(name);
  // A lone tab stop holds focus from mount (no focus event on Tab): an arrow moves keyboard focus within it.
  if (!into.has("data-focus-visible")) {
    await view.user.keyboard("{ArrowRight}");
    for (const name of emitted()) into.add(name);
  }
  const first = view
    .frame()
    .split("\n")
    .map((line) => line.replaceAll("│", " ").trim())
    .find((line) => line !== "" && !/^[╭╮╰╯─\s]+$/u.test(line));
  // Controls laid out in a row share a line: then the text of the first one is the target.
  const target = first === undefined ? null : (textOnce(view, first) ?? firstInRow(view, first));
  if (target === null) return;
  await view.user.hover(target);
  if (hoverDelay > 0) await new Promise((resolve) => setTimeout(resolve, hoverDelay));
  for (const name of emitted()) into.add(name);
  await view.user.pointer({ target, action: "down" });
  for (const name of emitted()) into.add(name);
  await view.user.pointer({ target, action: "up" });
  for (const name of emitted()) into.add(name);
  const button = soleButton(view);
  // A button below the rows the check mounts at has no cell to press.
  if (button === null || button.column === null || button.row === null) return;
  await view.user.press(button);
  for (const name of emitted()) into.add(name);
}

/**
 * Verifies a `ComponentDoc` against its files: required fields are filled, `props` are props of the
 * component's type (resolved with the TypeScript compiler API, so nothing is redeclared), `source`
 * equals the demo region of `file`, every demo renders and paints something at 40, 80 and 150
 * columns without the legacy bridge, and every documented `data-*` attribute is emitted by the demos (statically, after Tab,
 * on hover, while a pointer press is held, or after a press opened an overlay). `file` is the doc module (`<name>.doc.tsx`).
 */
export async function checkDoc(doc: ComponentDoc, file: string): Promise<ReadonlySet<string>> {
  expect(doc.name).not.toBe("");
  expect(doc.slug).toBe(doc.name.replaceAll(/(?<=[a-z])(?=[A-Z])/gu, "-").toLowerCase());
  expect(doc.description.trim()).not.toBe("");
  expect(doc.description.split(/(?<=[.!?])\s+/u).length).toBeLessThanOrEqual(2);
  expect(doc.a11y.role).not.toBe("");
  expect(doc.source.trim()).not.toBe("");
  expect(doc.source).toBe(regionText(file));
  for (const variant of doc.variants ?? []) {
    if (variant.source !== undefined) {
      expect(variant.source, variant.title).toBe(
        regionText(file, variantRegionStart(variant.title)),
      );
    }
  }
  const declared = declaredProps(
    file
      .replace("/showcase/src/docs/", "/packages/sytui/src/components/")
      .replace(/\.doc\.tsx$/u, ".ts"),
    doc.name,
  );
  for (const prop of doc.props) {
    expect(prop.description.trim(), prop.name).not.toBe("");
    expect(declared.has(prop.name), `prop ${prop.name} is declared`).toBe(true);
  }

  const seen = new Set<string>();
  const demos = [doc.Demo, ...(doc.variants ?? []).map((variant) => variant.Demo)];
  for (const Demo of demos) {
    for (const columns of COLUMNS) {
      const view = await mount(Demo(), { columns, rows: ROWS, painted: true });
      // A page whose demo is an empty panel documents nothing: a closed overlay needs its trigger.
      expect(paintsSomething(view, columns), `${doc.name} demo at ${columns} columns`).toBe(true);
      for (const name of emitted()) seen.add(name);
      if (columns === 80)
        await interact(
          view,
          seen,
          doc.name.startsWith("Tooltip") ? DEFAULT_TOOLTIP_DELAY + 100 : 0,
        );
      await view.unmount();
    }
  }
  for (const attribute of doc.dataAttributes) {
    expect(seen.has(attribute.name), `${attribute.name} is emitted by a demo`).toBe(true);
  }
  return seen;
}
