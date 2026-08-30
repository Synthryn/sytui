import type { ExtensionManifest } from "@sytui/spec";
import type { ExtensionApiRange, ExtensionApiVersion } from "./extension-api.ts";

/** Scopes that may appear in a declarative capability request. */
export type DeclarativeCapabilityRequestScope = "global" | "hover" | "input" | "output";

/** Scope carried by an admitted declarative capability grant. */
export type DeclarativeCapabilityGrantScope = "input";

export interface DeclarativeCapabilityRequest {
  readonly capability: string;
  readonly required: boolean;
  readonly scope: DeclarativeCapabilityRequestScope;
}

export type DeclarativeManifest = Omit<ExtensionManifest, "capabilityRequests" | "extensionClass"> &
  Readonly<{
    readonly extensionApi: ExtensionApiRange;
    readonly extensionClass: "declarative";
    readonly capabilityRequests: readonly DeclarativeCapabilityRequest[];
  }>;

export interface DeclarativeTheme {
  readonly id: string;
  readonly mode: "adaptive" | "dark" | "light";
  readonly tokenSetId: string;
  readonly recipeIds: readonly string[];
  readonly iconSetId: string | null;
  readonly keymapId: string | null;
}

export interface DeclarativeTokenSet {
  readonly id: string;
  readonly values: Readonly<Record<string, string>>;
  readonly aliases: Readonly<Record<string, string>>;
}

export interface DeclarativeKeyBinding {
  readonly keys: readonly string[];
  readonly command: string;
  readonly when: string | null;
}

export interface DeclarativeKeymap {
  readonly id: string;
  readonly bindings: readonly DeclarativeKeyBinding[];
}

export interface DeclarativeRecipeVariant {
  readonly name: string;
  readonly when: string;
  readonly values: Readonly<Record<string, string>>;
}

export interface DeclarativeRecipe {
  readonly id: string;
  readonly base: Readonly<Record<string, string>>;
  readonly variants: readonly DeclarativeRecipeVariant[];
}

export interface DeclarativeIcon {
  readonly id: string;
  readonly unicode: string;
  readonly ascii: string;
}

export interface DeclarativeIconSet {
  readonly id: string;
  readonly icons: readonly DeclarativeIcon[];
}

export type DeclarativeSceneNodeKind = "input" | "list" | "slot" | "text" | "view";

export interface DeclarativeSceneNode {
  readonly id: string;
  readonly kind: DeclarativeSceneNodeKind;
  readonly text: string | null;
  readonly label: string | null;
  readonly value: string | null;
  readonly recipeId: string | null;
  readonly children: readonly DeclarativeSceneNode[];
}

export interface DeclarativeSceneTemplate {
  readonly id: string;
  readonly root: DeclarativeSceneNode;
}

export interface DeclarativePackageResources {
  readonly themes: readonly DeclarativeTheme[];
  readonly tokenSets: readonly DeclarativeTokenSet[];
  readonly keymaps: readonly DeclarativeKeymap[];
  readonly recipes: readonly DeclarativeRecipe[];
  readonly iconSets: readonly DeclarativeIconSet[];
  readonly sceneTemplates: readonly DeclarativeSceneTemplate[];
}

export type DeclarativePackageSource =
  | Readonly<{ readonly kind: "bundled" }>
  | Readonly<{ readonly kind: "registry"; readonly reference: string }>
  | Readonly<{ readonly kind: "local"; readonly path: string }>;

export interface DeclarativePackage {
  readonly manifest: DeclarativeManifest;
  readonly source: DeclarativePackageSource;
  readonly resources: DeclarativePackageResources;
}

export interface DeclarativePackageLimits {
  readonly packageBytes: number;
  readonly themes: number;
  readonly tokenSets: number;
  readonly tokenValues: number;
  readonly keymaps: number;
  readonly keyBindings: number;
  readonly recipes: number;
  readonly recipeVariants: number;
  readonly iconSets: number;
  readonly icons: number;
  readonly sceneTemplates: number;
  readonly sceneNodes: number;
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly executionMicros: number;
  readonly hostCallMicros: number;
  readonly messageBytes: number;
  readonly sceneDepth: number;
  readonly pendingTasks: number;
  readonly eventsPerSecond: number;
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
  readonly persistentStateBytes: number;
  readonly restartsPerMinute: number;
}

export interface DeclarativeLoaderOptions {
  readonly platform: string;
  readonly profile: string;
  /** Host-owned acquisition identity; package source metadata is not trusted. */
  readonly expectedSource: DeclarativePackageSource;
  readonly extensionApiVersion?: ExtensionApiVersion;
  readonly contractRange?: string;
  readonly supportedContractRange?: string;
  readonly capabilities?: readonly string[];
  readonly resourceLimits?: Partial<DeclarativePackageLimits>;
  /** Optional digest cross-check for expectedProvenance; it never establishes registry trust alone. */
  readonly expectedProvenanceDigest?: string;
  /** Host-owned registry provenance identity expected for the selected package. */
  readonly expectedProvenance?: DeclarativeProvenanceRecord;
  readonly expectedSemanticHash?: string;
  readonly devMode?: boolean;
}

/** Immutable host record used to bind a registry package to its provenance. */
export interface DeclarativeProvenanceRecord {
  readonly packageId: string;
  readonly reference: string;
  readonly artifactDigest: string;
  readonly provenanceDigest: string;
}

export interface DeclarativeCapabilityGrant {
  readonly capability: string;
  readonly scope: DeclarativeCapabilityGrantScope;
}

export interface DeclarativeCapabilityResolution {
  readonly grantedCapabilities: readonly string[];
  readonly grantedCapabilityScopes: readonly DeclarativeCapabilityGrant[];
}

export interface LoadedDeclarativePackage {
  readonly package: DeclarativePackage;
  readonly grantedCapabilities: readonly string[];
  readonly grantedCapabilityScopes: readonly DeclarativeCapabilityGrant[];
}
