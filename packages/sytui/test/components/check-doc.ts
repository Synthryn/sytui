import { readFileSync } from "node:fs";
import { expect } from "vitest";
import { latestFocusHost, type DirectInstance } from "@sytui/react";
import { DEMO_REGION, type ComponentDoc } from "../../src/components/shared/doc.ts";
import { mount, type Mounted } from "./support.ts";

const COLUMNS = [40, 80, 150] as const;

/** The text between the region markers, as the showcase shows it. */
export function regionText(file: string): string {
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((line) => line.trim() === DEMO_REGION.start);
  const end = lines.findIndex((line, index) => index > start && line.trim() === DEMO_REGION.end);
  if (start === -1 || end === -1)
    throw new Error(`${file}: missing ${DEMO_REGION.start} / ${DEMO_REGION.end}`);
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

/** Reaches the states a static render does not show: focus (Tab) and hover over the first text. */
async function interact(view: Mounted, into: Set<string>): Promise<void> {
  await view.user.keyboard("{Tab}");
  for (const name of emitted()) into.add(name);
  const first = view
    .frame()
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  const target = first === undefined ? null : view.queryByText(first, { exact: false });
  if (target === null) return;
  await view.user.hover(target);
  for (const name of emitted()) into.add(name);
}

/**
 * Verifies a `ComponentDoc` against its files: required fields are filled, `props` are declared in
 * the component source, `source` equals the demo region of `file`, every demo renders at 40, 80 and
 * 150 columns without the legacy bridge, and every documented `data-*` attribute is emitted by the
 * demos (statically, after Tab, or on hover). `file` is the doc module (`<name>.doc.ts`).
 */
export async function checkDoc(doc: ComponentDoc, file: string): Promise<ReadonlySet<string>> {
  expect(doc.name).not.toBe("");
  expect(doc.slug).toBe(doc.name.replaceAll(/(?<=[a-z])(?=[A-Z])/gu, "-").toLowerCase());
  expect(doc.description.trim()).not.toBe("");
  expect(doc.description.split(/(?<=[.!?])\s+/u).length).toBeLessThanOrEqual(2);
  expect(doc.a11y.role).not.toBe("");
  expect(doc.source.trim()).not.toBe("");
  expect(doc.source).toBe(regionText(file));
  // `className`/`style`/`children` are inherited from the shared `RenderProps`.
  const component =
    readFileSync(file.replace(/\.doc\.ts$/u, ".ts"), "utf8") +
    readFileSync(new URL("../../src/components/shared/props-render.ts", import.meta.url), "utf8");
  for (const prop of doc.props) {
    expect(prop.description.trim(), prop.name).not.toBe("");
    expect(
      new RegExp(`\\b${prop.name}\\b`, "u").test(component),
      `prop ${prop.name} is declared`,
    ).toBe(true);
  }

  const seen = new Set<string>();
  const demos = [doc.Demo, ...(doc.variants ?? []).map((variant) => variant.Demo)];
  for (const Demo of demos) {
    for (const columns of COLUMNS) {
      const view = await mount(Demo(), { columns, rows: 12 });
      const legacy = view.legacyUsage();
      expect([
        legacy.bridgeMounts,
        legacy.bridgeUpdates,
        legacy.rootFallbacks,
        legacy.byComponent,
      ]).toEqual([0, 0, 0, {}]);
      for (const name of emitted()) seen.add(name);
      if (columns === 80) await interact(view, seen);
      await view.unmount();
    }
  }
  for (const attribute of doc.dataAttributes) {
    expect(seen.has(attribute.name), `${attribute.name} is emitted by a demo`).toBe(true);
  }
  return seen;
}
