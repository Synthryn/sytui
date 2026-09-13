import * as catalogueRegistrations from "./catalogue/registrations.ts";

void catalogueRegistrations;

export { AppShell } from "./catalogue/shell.ts";
export type { AppShellProps } from "./catalogue/shell.ts";

export { ResponsiveShell } from "./responsive-shell.ts";
export type {
  ResponsiveColumns,
  ResponsiveMode,
  ResponsiveNarrowMode,
  ResponsiveShellProps,
} from "./responsive-shell.ts";

export { Breadcrumb } from "./breadcrumb.ts";
export type { BreadcrumbItem, BreadcrumbProps } from "./breadcrumb.ts";

export {
  Chart,
  CHART_SEMANTIC_TRUNCATION_DISCLOSURE,
  MAX_CHART_SEMANTIC_VALUE_LENGTH,
} from "./catalogue/chart.ts";
export type {
  ChartInteractionPartStyles,
  ChartPartStyles,
  ChartPoint,
  ChartProps,
} from "./catalogue/chart.ts";
export * from "./catalogue/chart-renderer.ts";

export { CommandPalette } from "./catalogue/palette.ts";
export type {
  CommandPaletteItem,
  CommandPalettePartStyles,
  CommandPaletteProps,
} from "./catalogue/palette.ts";

export { CompactActions } from "./compact-actions.ts";
export type { CompactActionItem, CompactActionsProps } from "./compact-actions.ts";

export { StatusBar } from "./catalogue/status.ts";
export type {
  CatalogueTone,
  StatusBarItem,
  StatusBarProps,
  StatusBarRegion,
} from "./catalogue/status.ts";

export { Tree } from "./catalogue/tree.ts";
export type { TreeItem, TreeItemState, TreePartStyles, TreeProps } from "./catalogue/tree.ts";

export {
  Inspector,
  INSPECTOR_SENSITIVE_VALUE_DISCLOSURE,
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
