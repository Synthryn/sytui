import type { UIElement } from "@sytui/jsx";

export type CatalogueImplementation = (props: unknown) => UIElement;

export type CatalogueGroup =
  | "layout"
  | "content"
  | "forms"
  | "navigation"
  | "overlays"
  | "feedback"
  | "data"
  | "agent";

export interface CatalogueExample {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly render: () => UIElement;
}

export interface CatalogueDefinition {
  readonly name: string;
  readonly group: CatalogueGroup;
  readonly description: string;
  readonly props: readonly string[];
  readonly states: readonly string[];
  readonly examples: readonly CatalogueExample[];
  readonly component: CatalogueImplementation;
  readonly aliases?: readonly string[];
}

export interface CatalogueComponentEntry extends CatalogueDefinition {
  readonly aliases: readonly string[];
}

export interface CatalogueManifest {
  readonly revision: string;
  readonly hash: string;
  readonly components: readonly CatalogueComponentEntry[];
}
