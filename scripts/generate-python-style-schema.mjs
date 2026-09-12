import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const catalogPath = resolve(repositoryRoot, "spec/sytui/styleir-layout-catalog.json");
const coreSchemaPath = resolve(repositoryRoot, "spec/sytui/schemas/sytui.core.schema.json");
const outputPath = resolve(
  repositoryRoot,
  "crates/sytui-pyo3/python/sytui_reconciler/style_schema.py",
);
const mode = process.argv[2] ?? "--write";
if (mode !== "--write" && mode !== "--check") {
  throw new Error("use --write to regenerate the Python style schema or --check to verify it");
}

const catalog = readJson(catalogPath, "style catalog");
const coreSchema = readJson(coreSchemaPath, "core schema");
const artifact = buildArtifact(catalog, coreSchema);
const generated = renderPython(artifact);

if (mode === "--write") {
  writeFileSync(outputPath, generated, "utf8");
} else if (readFileSync(outputPath, "utf8") !== generated) {
  throw new Error(
    "Python style schema is stale; run node scripts/generate-python-style-schema.mjs",
  );
}

process.stdout.write(`Python style schema is ${mode === "--check" ? "clean" : "updated"}\n`);

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new Error(
      `${label} is invalid JSON: ${cause instanceof Error ? cause.message : "unknown error"}`,
      { cause },
    );
  }
}

function buildArtifact(catalogInput, coreSchemaInput) {
  validateCatalog(catalogInput);
  const entries = catalogInput.entries
    .filter((entry) => entry.access === "authorable" && entry.support === "accepted")
    .map(compactCatalogEntry);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const coreStyle = coreSchemaInput.$defs?.DeclaredStyle;
  if (!isRecord(coreStyle) || !isRecord(coreStyle.properties)) {
    throw new Error("core schema is missing the DeclaredStyle definition");
  }

  // Keep Python's existing host spellings, but derive their value contracts
  // from the canonical property entries instead of maintaining another schema.
  const projection = {
    layout: projectionGroup(
      {
        align: "align-items",
        direction: "direction",
        gap: "gap",
        height: "height",
        justify: "justify-content",
        minHeight: "min-height",
        minWidth: "min-width",
        overflow: "overflow",
        overflowX: "overflow-x",
        overflowY: "overflow-y",
        padding: "padding",
        paddingBottom: "padding-bottom",
        paddingLeft: "padding-left",
        paddingRight: "padding-right",
        paddingTop: "padding-top",
        scrollbarWidth: "scrollbarWidth",
        textAlign: "text-align",
        width: "width",
      },
      byName,
      coreStyle.properties.layout.properties,
    ),
    paint: projectionGroup(
      {
        background: "background-color",
        border: "border-color",
        borderBottomWidth: "border-bottom-width",
        borderLeftWidth: "border-left-width",
        borderRightWidth: "border-right-width",
        borderTopWidth: "border-top-width",
        borderWidth: "border-width",
        emphasis: "emphasis",
        foreground: "color",
        opacity: "opacity",
        radius: "border-radius",
        truncate: "text-overflow",
      },
      byName,
      coreStyle.properties.paint.properties,
    ),
    interaction: projectionGroup(
      {
        disabled: "disabled",
        focusable: "focusable",
        pointerEvents: "pointer-events",
      },
      byName,
      coreStyle.properties.interaction.properties,
    ),
    glyph: projectionGroup({ glyphProfile: "glyph-profile" }, byName, {}),
  };

  return {
    artifactRevision: "0.1",
    source: {
      contractId: catalogInput.contractId,
      revision: catalogInput.revision,
      registryRevision: catalogInput.registryRevision,
      manifestDigest: catalogInput.manifestDigest,
      coreContractId: "sytui.core",
      coreRevision: coreSchemaInput.$defs?.ContractIdentity?.properties?.revision?.const ?? "0.10",
      coreSchemaDigest: sha256(canonicalJson(coreSchemaInput)),
    },
    canonical: {
      layout: canonicalProjection(
        projection.layout,
        byName,
        coreStyle.properties.layout.properties,
      ),
      paint: canonicalProjection(projection.paint, byName, coreStyle.properties.paint.properties),
      interaction: canonicalProjection(
        projection.interaction,
        byName,
        coreStyle.properties.interaction.properties,
      ),
      glyph: canonicalProjection(projection.glyph, byName, {}),
    },
    python: projection,
  };
}

function validateCatalog(catalogValue) {
  if (
    !isRecord(catalogValue) ||
    catalogValue.contractId !== "sytui.style-catalog" ||
    typeof catalogValue.revision !== "string" ||
    typeof catalogValue.registryRevision !== "string" ||
    catalogValue.hashAlgorithm !== "sha256" ||
    typeof catalogValue.manifestDigest !== "string" ||
    !Array.isArray(catalogValue.entries)
  ) {
    throw new Error("style catalog identity is malformed");
  }
  const digestPayload = { ...catalogValue };
  delete digestPayload.manifestDigest;
  delete digestPayload.vectors;
  if (sha256(canonicalJson(digestPayload)) !== catalogValue.manifestDigest) {
    throw new Error("style catalog manifestDigest is stale");
  }
  const names = new Set();
  const ids = new Set();
  for (const entry of catalogValue.entries) {
    if (
      !isRecord(entry) ||
      !Number.isSafeInteger(entry.id) ||
      typeof entry.name !== "string" ||
      typeof entry.family !== "string" ||
      typeof entry.valueKind !== "string" ||
      names.has(entry.name) ||
      ids.has(entry.id)
    ) {
      throw new Error("style catalog entries are malformed or duplicated");
    }
    names.add(entry.name);
    ids.add(entry.id);
  }
}

function compactCatalogEntry(entry) {
  const result = {
    id: entry.id,
    name: entry.name,
    family: entry.family,
    valueKind: entry.valueKind,
  };
  const schema = entry.schema;
  if (isRecord(schema)) {
    if (Array.isArray(schema.values)) result.enumValues = schema.values;
    else if (entry.valueKind === "length") {
      result.bounds = [schema.maxFixed, schema.maxPercent, schema.maxFlexWeight];
    } else if (entry.valueKind === "integer") {
      result.bounds = [schema.min, schema.max];
    } else if (entry.valueKind === "fixed-point") {
      result.bounds = [schema.scale, schema.minRaw, schema.maxRaw];
    } else if (entry.valueKind === "text") {
      result.maxBytes = schema.maxBytes;
    }
  }
  return result;
}

function projectionGroup(names, canonicalEntries, coreProperties) {
  return Object.fromEntries(
    Object.entries(names).map(([pythonName, canonicalName]) => {
      const entry = canonicalEntries.get(canonicalName);
      const coreProperty = coreProperties[canonicalName];
      if (entry === undefined && coreProperty === undefined) {
        throw new Error(`Python style projection references missing property ${canonicalName}`);
      }
      return [pythonName, compactProjectionEntry(canonicalName, entry, coreProperty)];
    }),
  );
}

function compactProjectionEntry(name, entry, coreProperty) {
  if (entry !== undefined) {
    return {
      property: name,
      valueKind: entry.valueKind,
      ...(entry.enumValues === undefined ? {} : { enumValues: entry.enumValues }),
      ...(entry.bounds === undefined ? {} : { bounds: entry.bounds }),
      ...(entry.maxBytes === undefined ? {} : { maxBytes: entry.maxBytes }),
    };
  }
  return {
    property: name,
    valueKind: coreValueKind(coreProperty),
    ...(coreEnumValues(coreProperty) === undefined
      ? {}
      : { enumValues: coreEnumValues(coreProperty) }),
    ...(coreBounds(coreProperty) === undefined ? {} : { bounds: coreBounds(coreProperty) }),
    ...(coreProperty.maxLength === undefined ? {} : { maxBytes: coreProperty.maxLength }),
  };
}

function canonicalProjection(projection, canonicalEntries, coreProperties) {
  return Object.values(projection).map((metadata) => {
    const entry = canonicalEntries.get(metadata.property);
    if (entry !== undefined) return entry;
    const coreProperty = coreProperties[metadata.property];
    if (coreProperty === undefined) {
      throw new Error(`Python style projection references missing property ${metadata.property}`);
    }
    return {
      name: metadata.property,
      valueKind: metadata.valueKind,
      ...(metadata.enumValues === undefined ? {} : { enumValues: metadata.enumValues }),
      ...(metadata.bounds === undefined ? {} : { bounds: metadata.bounds }),
      ...(metadata.maxBytes === undefined ? {} : { maxBytes: metadata.maxBytes }),
    };
  });
}

function coreValueKind(value) {
  if (value.type === "boolean") return "boolean";
  if (value.type === "integer") return "integer";
  if (value.type === "string") return "text";
  if (value.type === "array") return "array";
  if (Array.isArray(value.oneOf)) return "length";
  if (Array.isArray(value.enum)) return "enum";
  if (value.$ref === "#/$defs/Identifier") return "text";
  throw new Error(`core style property has unsupported schema: ${JSON.stringify(value)}`);
}

function coreEnumValues(value) {
  if (Array.isArray(value.enum)) return value.enum;
  if (value.type === "array" && Array.isArray(value.items?.enum)) return value.items.enum;
  return undefined;
}

function coreBounds(value) {
  if (value.minimum === undefined || value.maximum === undefined) return undefined;
  return [value.minimum, value.maximum];
}

function renderPython(artifactValue) {
  return `# This file is generated by scripts/generate-python-style-schema.mjs.\n\nfrom typing import Final\n\nSTYLE_SCHEMA: Final = ${renderPythonValue(artifactValue, 0)}\nSTYLE_SCHEMA_SOURCE: Final = STYLE_SCHEMA["source"]\nSTYLE_CANONICAL_SCHEMA: Final = STYLE_SCHEMA["canonical"]\nSTYLE_PYTHON_SCHEMA: Final = STYLE_SCHEMA["python"]\nSTYLE_LAYOUT_SCHEMA: Final = STYLE_PYTHON_SCHEMA["layout"]\nSTYLE_PAINT_SCHEMA: Final = STYLE_PYTHON_SCHEMA["paint"]\nSTYLE_INTERACTION_SCHEMA: Final = STYLE_PYTHON_SCHEMA["interaction"]\nSTYLE_GLYPH_SCHEMA: Final = STYLE_PYTHON_SCHEMA["glyph"]\nSTYLE_ROOT_KEYS: Final = frozenset(("glyphProfile", "interaction", "layout", "paint"))\nSTYLE_LAYOUT_KEYS: Final = frozenset(STYLE_LAYOUT_SCHEMA)\nSTYLE_PAINT_KEYS: Final = frozenset(STYLE_PAINT_SCHEMA)\nSTYLE_INTERACTION_KEYS: Final = frozenset(STYLE_INTERACTION_SCHEMA)\nSTYLE_GLYPH_KEYS: Final = frozenset(STYLE_GLYPH_SCHEMA)\n`;
}

function renderPythonValue(value, indent) {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const childIndent = indent + 2;
    const children = value
      .map((child) => `${" ".repeat(childIndent)}${renderPythonValue(child, childIndent)}`)
      .join(",\n");
    return `[\n${children},\n${" ".repeat(indent)}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const childIndent = indent + 2;
    const children = entries
      .map(
        ([key, child]) =>
          `${" ".repeat(childIndent)}${JSON.stringify(key)}: ${renderPythonValue(child, childIndent)}`,
      )
      .join(",\n");
    return `{\n${children},\n${" ".repeat(indent)}}`;
  }
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  return JSON.stringify(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted(compareUtf16)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function compareUtf16(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
