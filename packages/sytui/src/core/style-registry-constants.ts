export const MAX_STYLE_REGISTRY_BYTES = 256 * 1024;
export const MAX_STYLE_EXTENSION_BYTES = 512 * 1024;
export const MAX_STYLE_REGISTRY_ENTRIES = 512;
export const MAX_STYLE_EXTENSION_RANGES = 64;
export const MAX_STYLE_EXTENSION_UTILITIES = 128;
export const MAX_STYLE_EXTENSION_VARIANTS = 64;

/** Stable identity for canonical StyleRegistry metadata and bytes. */
export const STYLE_REGISTRY_CONTRACT_ID = "sytui.style-registry" as const;
/** Stable identity for declarative utility and variant bytes. */
export const STYLE_EXTENSION_CONTRACT_ID = "sytui.style-extensions" as const;
/** Current canonical `StyleRegistry` wire revision consumed by the engine. */
export const CURRENT_STYLE_REGISTRY_REVISION = "0.5" as const;
/** Current canonical StyleIR catalog revision used for admission metadata. */
export const CURRENT_STYLE_CATALOG_REVISION = "0.20" as const;
/** Current declarative utility/variant revision consumed by the engine. */
export const CURRENT_STYLE_EXTENSION_REVISION = "0.3" as const;

export const DEFAULT_STYLE_REGISTRY_NAMESPACE = "sytui.extensions";
