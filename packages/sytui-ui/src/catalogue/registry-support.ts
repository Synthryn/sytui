import type { UIElement } from "@sytui/jsx";
import { COMPONENT_CATALOGUE_METADATA, type ComponentCatalogueMetadata } from "@sytui/spec";
import type { CatalogueComponent } from "../component-types.ts";
import type {
  CatalogueContract,
  CatalogueDefinition,
  CatalogueEventName,
  CatalogueExample,
  CatalogueGroup,
  CatalogueImplementation,
} from "./registry-types.ts";

const componentBindings = new Map<string, CatalogueImplementation>();

/** One order is shared by every first-party component and replacement. */
export const CATALOGUE_RECIPE_PRECEDENCE: CatalogueContract["recipePrecedence"] = [
  "defaultRecipe",
  "className",
  "style",
  "partStyles",
] as const;
Object.freeze(CATALOGUE_RECIPE_PRECEDENCE);

export function registerCatalogueComponents(components: Readonly<Record<string, unknown>>): void {
  for (const [name, implementation] of Object.entries(components)) {
    componentBindings.set(name, asComponent(implementation));
  }
}

export function deferredComponent(name: string): CatalogueImplementation {
  return (props: unknown): UIElement => {
    const implementation = componentBindings.get(name);
    if (implementation === undefined) throw new Error(`catalogue component ${name} is unavailable`);
    return implementation(props);
  };
}

export function asComponent(value: unknown): CatalogueImplementation {
  if (typeof value !== "function") throw new Error("catalogue component must be callable");
  return (props: unknown): UIElement => {
    const result: unknown = Reflect.apply(value, undefined, [props]);
    if (!isUIElement(result)) throw new Error("catalogue component returned an invalid element");
    return result;
  };
}

function isUIElement(value: unknown): value is UIElement {
  if (typeof value !== "object" || value === null) return false;
  if (!("kind" in value) || !("key" in value) || !("props" in value) || !("children" in value)) {
    return false;
  }
  return typeof value.kind === "string" && (typeof value.key === "string" || value.key === null);
}

export function example(
  implementation: unknown,
  name: string,
  source: string,
  props: Readonly<Record<string, unknown>>,
  renderProps: unknown = props,
  renderPropsFactory?: () => unknown,
  id = "default",
  title = name,
): CatalogueExample {
  const render = asComponent(implementation);
  return Object.freeze({
    id,
    title,
    source,
    props: Object.freeze({ ...props }),
    render: () => render(renderPropsFactory?.() ?? renderProps),
  });
}

export function definition(
  implementation: unknown,
  name: string,
  group: CatalogueGroup,
  description: string,
  props: readonly string[],
  states: readonly string[],
  examples: readonly CatalogueExample[],
  aliases: readonly string[] = [],
  contract?: CatalogueContract,
): CatalogueDefinition {
  return Object.freeze({
    component: asComponent(implementation),
    description,
    examples: Object.freeze([...examples]),
    group,
    name,
    props: Object.freeze([...props]),
    states: Object.freeze([...states]),
    aliases: Object.freeze([...aliases]),
    contract: contract ?? createCatalogueContract(name, group, props, states),
  });
}

export function component<Props extends object>(
  implementation: CatalogueComponent<Props> | CatalogueImplementation,
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
  renderProps: unknown,
  sampleProps: Readonly<Record<string, unknown>> = {},
  aliases: readonly string[] = [],
  renderPropsFactory?: () => unknown,
  contract?: CatalogueContract,
  exampleSource?: string,
): CatalogueDefinition {
  return definition(
    implementation,
    name,
    group,
    `${name} component.`,
    props,
    states,
    [
      example(
        implementation,
        name,
        exampleSource ?? renderExampleSource(name, sampleProps),
        sampleProps,
        renderProps,
        renderPropsFactory,
      ),
    ],
    aliases,
    contract,
  );
}

function renderExampleSource(name: string, props: Readonly<Record<string, unknown>>): string {
  const attributes = Object.entries(props)
    .filter(([, value]) => value !== undefined)
    .map(([prop, value]) => ` ${prop}={${JSON.stringify(value)}}`)
    .join("");
  return `<${name}${attributes} />`;
}

/** Build the stable metadata used by the public catalogue manifest. */
export function createCatalogueContract(
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
): CatalogueContract {
  const metadata = COMPONENT_CATALOGUE_METADATA.find((entry) => entry.name === name);
  if (metadata !== undefined) return contractFromMetadata(metadata);

  const partNames = defaultParts(props);
  const dataAttributes = [
    "data-part",
    "data-state",
    ...states.filter((state) => state !== "default").map((state) => dataAttribute(state)),
  ];
  const eventNames = defaultEvents(group, props, states);
  const semantics = defaultSemantics(group);
  return Object.freeze({
    parts: Object.freeze([...new Set(partNames)]),
    states: Object.freeze([...new Set(states)]),
    dataAttributes: Object.freeze([...new Set(dataAttributes)]),
    events: Object.freeze([...new Set(eventNames)]),
    semantics: Object.freeze([...new Set(semantics)]),
    defaultRecipe: null,
    recipePrecedence: CATALOGUE_RECIPE_PRECEDENCE,
  });
}

/** Retain the generated contract while correcting its lifecycle state projection. */
export function withCatalogueStateMetadata(
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
  dataAttributes: readonly string[],
): CatalogueContract {
  const contract = createCatalogueContract(name, group, props, states);
  return Object.freeze({
    ...contract,
    states: Object.freeze([...states]),
    dataAttributes: Object.freeze([...dataAttributes]),
  });
}

function contractFromMetadata(metadata: ComponentCatalogueMetadata): CatalogueContract {
  return Object.freeze({
    parts: Object.freeze([...metadata.parts]),
    states: Object.freeze([...metadata.states]),
    dataAttributes: Object.freeze([...metadata.dataAttributes]),
    events: Object.freeze([...metadata.events]),
    semantics: Object.freeze([...metadata.semantics]),
    defaultRecipe: metadata.recipes.default,
    recipePrecedence: CATALOGUE_RECIPE_PRECEDENCE,
  });
}

function defaultParts(props: readonly string[]): readonly string[] {
  const parts = ["root"];
  if (props.includes("children")) parts.push("content");
  if (props.some((prop) => ["items", "rows", "entries", "points", "panes"].includes(prop))) {
    parts.push("item");
  }
  return parts;
}

function defaultEvents(
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
): readonly CatalogueEventName[] {
  const events: CatalogueEventName[] = [];
  if (group === "forms" || group === "navigation" || group === "overlays") {
    events.push("focus", "blur");
  }
  if (props.includes("items") || props.includes("rows") || props.includes("selectedId")) {
    events.push("select");
  }
  if (props.includes("open")) events.push("open", "close");
  if (props.includes("value")) events.push("change");
  if (states.some((state) => ["loading", "failure"].includes(state))) events.push("update");
  return events;
}

function defaultSemantics(
  group: CatalogueGroup,
): readonly CatalogueContract["semantics"][number][] {
  switch (group) {
    case "forms":
      return ["region"];
    case "navigation":
      return ["list"];
    case "overlays":
      return ["dialog"];
    case "feedback":
      return ["status"];
    case "agent":
      return ["log"];
    case "layout":
    case "content":
    case "data":
      return ["region"];
  }
}

function dataAttribute(value: string): string {
  return `data-${value
    .replace(/([a-z])([A-Z])/gu, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/gu, "-")
    .toLowerCase()}`;
}
