export { AppShell } from "./catalogue/shell.ts";
export type { AppShellProps } from "./catalogue/shell.ts";

export { Breadcrumb } from "./breadcrumb.ts";
export type { BreadcrumbItem, BreadcrumbProps } from "./breadcrumb.ts";

export { Chart } from "./catalogue/chart.ts";
export type {
  ChartInteractionPartStyles,
  ChartPartStyles,
  ChartPoint,
  ChartProps,
} from "./catalogue/chart.ts";
export * from "./catalogue/chart-renderer.ts";
export * from "./catalogue/chart-interaction.ts";

export { CommandPalette } from "./catalogue/palette.ts";
export type {
  CommandPaletteItem,
  CommandPalettePartStyles,
  CommandPaletteProps,
} from "./catalogue/palette.ts";

export { CompactActions } from "./compact-actions.ts";
export type { CompactActionItem, CompactActionsProps } from "./compact-actions.ts";

export { StatusBar } from "./catalogue/status.ts";
export type { CatalogueTone, StatusBarItem, StatusBarProps } from "./catalogue/status.ts";

export { Tree } from "./catalogue/tree.ts";
export type { TreeItem, TreeItemState, TreePartStyles, TreeProps } from "./catalogue/tree.ts";

export {
  Inspector,
  MAX_INSPECTOR_DEPTH,
  MAX_INSPECTOR_DESCRIPTION_LENGTH,
  MAX_INSPECTOR_ITEMS,
  MAX_INSPECTOR_LABEL_LENGTH,
  MAX_INSPECTOR_SECTIONS,
  MAX_INSPECTOR_VALUE_LENGTH,
} from "./catalogue/inspector.ts";
export type {
  InspectorItem,
  InspectorProps,
  InspectorSection,
  InspectorSensitiveValuePolicy,
  InspectorValue,
} from "./catalogue/inspector.ts";

export {
  buildCatalogue,
  CATALOGUE,
  CATALOGUE_HASH,
  CATALOGUE_MANIFEST,
  CATALOGUE_RECIPE_PRECEDENCE,
  CATALOGUE_REVISION,
  CATALOGUE_TRUSTED_HASHES,
  COMPONENT_CATALOGUE,
  COMPONENT_CATALOGUE_HASH,
  COMPONENT_CATALOGUE_REVISION,
  catalogueCanonicalJson,
  catalogueHash,
  getCatalogueComponent,
  getCatalogueContract,
  createCatalogueContract,
  verifyCatalogueHash,
} from "./catalogue/registry.ts";
export type {
  CatalogueContract,
  CatalogueComponentEntry,
  CatalogueDefinition,
  CatalogueEventName,
  CatalogueExample,
  CatalogueGroup,
  CatalogueManifest,
} from "./catalogue/registry.ts";
