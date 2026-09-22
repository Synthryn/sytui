import { describe, expect, it } from "vitest";

import { getCatalogueComponent } from "../src/index.ts";
import { renderNative } from "./helpers.ts";

type LifecycleComponent = {
  name: string;
  states: readonly string[];
  dataAttributes: readonly string[];
  examples: readonly string[];
  role: string;
  statusExamples: readonly string[];
};

const LIFECYCLE_COMPONENTS = [
  {
    name: "StatusState",
    states: ["default", "empty", "loading", "failure"],
    dataAttributes: ["data-part", "data-state", "data-empty", "data-loading", "data-failure"],
    examples: ["empty", "loading", "failure"],
    role: "status",
    statusExamples: ["empty", "loading", "failure"],
  },
  {
    name: "Image",
    states: ["default", "empty", "truncated", "loading", "failure"],
    dataAttributes: [
      "data-part",
      "data-state",
      "data-empty",
      "data-truncated",
      "data-loading",
      "data-failure",
    ],
    examples: ["empty", "loading", "failure"],
    role: "region",
    statusExamples: [],
  },
  {
    name: "Media",
    states: ["default", "empty", "truncated", "loading", "failure"],
    dataAttributes: [
      "data-part",
      "data-state",
      "data-empty",
      "data-truncated",
      "data-loading",
      "data-failure",
    ],
    examples: ["empty", "loading", "failure"],
    role: "region",
    statusExamples: [],
  },
  {
    name: "Avatar",
    states: ["default", "empty", "truncated", "loading", "failure"],
    dataAttributes: [
      "data-part",
      "data-state",
      "data-empty",
      "data-truncated",
      "data-loading",
      "data-failure",
    ],
    examples: ["empty", "loading", "failure"],
    role: "region",
    statusExamples: [],
  },
  {
    name: "DataGrid",
    states: ["default", "selected", "empty", "loading", "failure"],
    dataAttributes: [
      "data-part",
      "data-state",
      "data-selected",
      "data-empty",
      "data-loading",
      "data-failure",
    ],
    examples: ["empty", "loading", "failure"],
    role: "grid",
    statusExamples: ["loading", "failure"],
  },
] as const satisfies readonly LifecycleComponent[];

function requireCatalogueComponent(
  name: string,
): NonNullable<ReturnType<typeof getCatalogueComponent>> {
  const component = getCatalogueComponent(name);
  if (component === undefined) throw new Error(`missing catalogue component ${name}`);
  return component;
}

describe("catalogue lifecycle examples", () => {
  it.each(LIFECYCLE_COMPONENTS)(
    "publishes and renders $name lifecycle states at 20 columns",
    (item) => {
      const component = requireCatalogueComponent(item.name);
      expect(component.states).toEqual(item.states);
      expect(component.contract.states).toEqual(item.states);
      expect(component.contract.dataAttributes).toEqual(item.dataAttributes);
      expect(component.examples.map((entry) => entry.id)).toEqual(item.examples);

      for (const example of component.examples) {
        const element = example.render();
        const rendered = renderNative(element, { viewport: { columns: 20, rows: 8 } });

        expect(rendered.ok, `${item.name} ${example.id}`).toBe(true);
        expect(element.props.semantics).toMatchObject({ role: item.role });
        expect(
          rendered.value.scene.nodes.some((node) => node.semantics?.role === item.role),
          `${item.name} ${example.id} semantic role`,
        ).toBe(true);
        expect(rendered.value.scene.nodes.some((node) => node.semantics?.role === "status")).toBe(
          item.statusExamples.includes(example.id),
        );
      }
    },
  );
});
