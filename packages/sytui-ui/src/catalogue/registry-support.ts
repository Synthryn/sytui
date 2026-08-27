import type { UIElement } from "@sytui/jsx";
import type { CatalogueComponent } from "../component-types.ts";
import type {
  CatalogueDefinition,
  CatalogueExample,
  CatalogueGroup,
  CatalogueImplementation,
} from "./registry-types.ts";

const componentBindings = new Map<string, CatalogueImplementation>();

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
): CatalogueExample {
  const render = asComponent(implementation);
  return Object.freeze({
    id: "default",
    title: name,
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
): CatalogueDefinition {
  return definition(
    implementation,
    name,
    group,
    `${name} component.`,
    props,
    states,
    [example(implementation, name, `<${name} />`, sampleProps, renderProps, renderPropsFactory)],
    aliases,
  );
}
