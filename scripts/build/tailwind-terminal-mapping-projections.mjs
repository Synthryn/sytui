// Property admission does not imply that every corresponding utility spelling
// executes. Concrete supported literals are classified before this fallback.
export const PROPERTY_ONLY_UTILITY_TARGETS = Object.freeze([
  "font-weight",
  "font-style",
  "text-decoration",
  "text-overflow",
  "overflow-x",
  "overflow-y",
  "pointer-events",
  "min-width",
  "min-height",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
]);

// `tokenIndex` (default 0) selects the literal token inside a mixed literal/pattern entry.
export const ENTRY_TOKEN_PROJECTIONS = Object.freeze({
  295: Object.freeze({
    label: ".border-*-# / .border-t-2",
    tokens: Object.freeze([".border-*-#", ".border-t-2"]),
    tokenIndex: 1,
    baseProperty: "border-width",
    literalProperty: "border-top-width",
  }),
  407: Object.freeze({
    label: ".items-stretch / .items-*",
    tokens: Object.freeze([".items-stretch", ".items-*"]),
    baseProperty: "flex-direction",
    literalProperty: "align-items",
  }),
  409: Object.freeze({
    label: ".justify-start / .justify-*",
    tokens: Object.freeze([".justify-start", ".justify-*"]),
    baseProperty: "flex-direction",
    literalProperty: "justify-content",
  }),
  537: Object.freeze({
    label: ".list-disc / .list-*",
    tokens: Object.freeze([".list-disc", ".list-*"]),
    baseProperty: null,
    literalProperty: "list-style-type",
    propertyResolution: "heterogeneous",
  }),
});

export function entryProjectionMetadataErrors(mapping, source, index) {
  const projection = ENTRY_TOKEN_PROJECTIONS[index];
  const path = `entries[${index}].tokenMappings`;
  const errors = [];
  if (projection === undefined) {
    if (Object.hasOwn(mapping, "tokenMappings") || Object.hasOwn(mapping, "propertyResolution")) {
      errors.push(`${path} has unsupported tokenMappings/propertyResolution`);
    }
    return errors;
  }
  if (
    source.label !== projection.label ||
    JSON.stringify(source.tokens) !== JSON.stringify(projection.tokens)
  ) {
    errors.push(`${path} canonical literal source is stale`);
  }
  if (
    mapping.propertyResolution !== projection.propertyResolution ||
    Object.hasOwn(mapping, "propertyResolution") !== Boolean(projection.propertyResolution)
  ) {
    errors.push(`${path}.propertyResolution is not canonical`);
  }
  return errors;
}

export function nonEntryProjectionMetadataErrors(manifest) {
  const errors = [];
  if (Object.hasOwn(manifest, "propertyResolution")) {
    errors.push("root propertyResolution is invalid");
  }
  for (const section of ["utilityNamespaces", "variants", "legacyAliases", "styleProperties"]) {
    if (!Array.isArray(manifest[section])) continue;
    for (const [index, record] of manifest[section].entries()) {
      if (
        typeof record === "object" &&
        record !== null &&
        !Array.isArray(record) &&
        (Object.hasOwn(record, "tokenMappings") || Object.hasOwn(record, "propertyResolution"))
      ) {
        errors.push(`${section}[${index}] has non-entry metadata`);
      }
    }
  }
  return errors;
}
