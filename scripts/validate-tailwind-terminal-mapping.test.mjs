import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CLASSIFICATIONS,
  canonicalEntryProperty,
  INVENTORY_PATH,
  MANIFEST_PATH,
  NATIVE_MOTION_AUTHORING_CAPABILITY,
  STYLE_CATALOG_PATH,
  expectedCatalogMapping,
  expectedRequiredCapabilities,
  expectedVariantMapping,
  matchVariantCatalogVariant,
  sha256,
  validateMapping,
} from "./validate-tailwind-terminal-mapping.mjs";
import { reconcileMapping } from "./generate-tailwind-terminal-mapping.mjs";

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
const baselineMapping = JSON.parse(
  readFileSync(new URL("../spec/tailwind-terminal-mapping-0.22.json", import.meta.url), "utf8"),
);
const inventoryBytes = readFileSync(INVENTORY_PATH);
const inventory = JSON.parse(inventoryBytes);
const catalog = JSON.parse(readFileSync(STYLE_CATALOG_PATH, "utf8"));
const inventoryDigest = sha256(inventoryBytes);

function clone(value) {
  return structuredClone(value);
}

function errorsFor(value, sourceInventory = inventory) {
  return validateMapping(value, sourceInventory, catalog, inventoryDigest);
}

void test("accepts the complete token, namespace, variant, and StyleIR mapping", () => {
  assert.deepEqual(errorsFor(manifest), []);
  assert.deepEqual(
    Object.keys(manifest.classifications).toSorted(),
    [...CLASSIFICATIONS].toSorted(),
  );
  assert.equal(manifest.entries.length, inventory.entries.length);
  assert.equal(manifest.utilityNamespaces.length, 597);
  assert.equal(manifest.variants.length, inventory.variants.length);
  assert.equal(manifest.legacyAliases.length, inventory.legacyAliases.length);
});

void test("keeps discarded border geometry utilities on the canonical diagnostic route", () => {
  const geometry = manifest.entries.filter((entry) =>
    ["Borders", "Divide", "Ring"].includes(entry.category),
  );
  const unsupported = geometry.filter((entry) => entry.property === null);

  // Side and corner radii (`.rounded-t-xl`) are retained as border-radius, not discarded.
  assert.equal(unsupported.length, 69);
  assert.ok(unsupported.every((entry) => !entry.label.startsWith(".rounded-")));
  assert.ok(unsupported.every((entry) => entry.classification === "unsupported"));
  assert.ok(
    unsupported.every(
      (entry) => entry.route.cell === "diagnostic" && entry.route.rich === "diagnostic",
    ),
  );
});

void test("binds the mapping to the exact inventory digest and sha256 algorithm", () => {
  assert.equal(manifest.hashAlgorithm, "sha256");
  assert.equal(manifest.inventory.hashAlgorithm, "sha256");
  assert.equal(manifest.inventory.digest, inventoryDigest);
  assert.deepEqual(manifest.inventory.counts, {
    entries: 1567,
    namespaces: 597,
    variants: 137,
    aliases: 25,
  });

  const mutated = clone(manifest);
  mutated.hashAlgorithm = "SHA-256";
  assert.ok(errorsFor(mutated).some((error) => /hashAlgorithm must be exactly/u.test(error)));
});

void test("publishes the native motion authoring requirement for conditional properties", () => {
  assert.ok(manifest.capabilities.includes(NATIVE_MOTION_AUTHORING_CAPABILITY));
  const conditional = manifest.styleProperties.filter(
    (entry) => entry.classification === "conditional-native",
  );
  assert.deepEqual(conditional.map((entry) => entry.property).toSorted(), [
    "transition-delay",
    "transition-duration",
    "transition-property",
    "transition-timing-function",
  ]);
  assert.ok(
    conditional.every(
      (entry) =>
        JSON.stringify(entry.requiredCapabilities) ===
        JSON.stringify([NATIVE_MOTION_AUTHORING_CAPABILITY]),
    ),
  );
  const missing = clone(manifest);
  missing.styleProperties.find(
    (entry) => entry.property === "transition-duration",
  ).requiredCapabilities = ["none"];
  assert.ok(
    errorsFor(missing).some((error) =>
      /conditional-native requires native-motion-authoring/u.test(error),
    ),
  );
});

void test("derives and validates opacity compositor capability from the catalog", () => {
  const catalogOpacity = catalog.entries.find((entry) => entry.name === "opacity");
  const mappedOpacity = manifest.styleProperties.find((entry) => entry.property === "opacity");
  assert.ok(catalogOpacity);
  assert.ok(mappedOpacity);
  assert.deepEqual(expectedRequiredCapabilities(catalogOpacity), ["composited-media"]);
  assert.deepEqual(mappedOpacity.requiredCapabilities, ["composited-media"]);

  const stale = clone(manifest);
  stale.styleProperties.find((entry) => entry.property === "opacity").requiredCapabilities = [
    "none",
  ];
  assert.ok(
    errorsFor(stale).some((error) =>
      /styleProperties\[\d+\]\.requiredCapabilities disagrees with StyleIR catalog/u.test(error),
    ),
  );
  const incapable = clone(manifest);
  incapable.capabilities = incapable.capabilities.filter(
    (capability) => capability !== "composited-media",
  );
  assert.ok(
    errorsFor(incapable).some((error) =>
      /styleProperties\[\d+\]\.requiredCapabilities references an undeclared capability/u.test(
        error,
      ),
    ),
  );
  const regenerated = reconcileMapping(stale, inventory, catalog, inventoryDigest);
  assert.deepEqual(
    regenerated.styleProperties.find((entry) => entry.property === "opacity").requiredCapabilities,
    ["composited-media"],
  );
});

void test("reports malformed capability metadata without throwing", () => {
  const malformed = clone(manifest);
  malformed.capabilities = { "native-motion-authoring": true };
  assert.ok(
    errorsFor(malformed).some((error) => /capabilities must be a non-empty array/u.test(error)),
  );
});

void test("reconciles the committed mapping from the current inventory without drift", () => {
  assert.deepEqual(reconcileMapping(manifest, inventory, catalog, inventoryDigest), manifest);
});

void test("migrates the frozen mapping template to the current catalogue", () => {
  assert.deepEqual(
    errorsFor(reconcileMapping(baselineMapping, inventory, catalog, inventoryDigest)),
    [],
  );
});

void test("reports executable retained attributes without analogue inference", () => {
  assert.equal(manifest.revision, "0.24");
  assert.equal(manifest.styleCatalog, "sytui.style-catalog@0.20");
  for (const property of ["scrollbar-width", "text-intensity", "text-inverse"]) {
    const mappingEntry = manifest.styleProperties.find((entry) => entry.property === property);
    const catalogEntry = catalog.entries.find((entry) => entry.name === property);
    assert.ok(mappingEntry);
    assert.ok(catalogEntry);
    assert.equal(mappingEntry.classification, "exact-cell");
    assert.equal(mappingEntry.route.cell, "cell");
    assert.equal(mappingEntry.route.rich, "cell");
    assert.equal(catalogEntry.cellOutcome, "direct");
    assert.deepEqual(expectedCatalogMapping(catalogEntry).route, mappingEntry.route);
    assert.equal(mappingEntry.catalogFallback, "cell");
    assert.deepEqual(mappingEntry.requiredCapabilities, ["none"]);
    const missing = clone(manifest);
    missing.styleProperties = missing.styleProperties.filter(
      (entry) => entry.property !== property,
    );
    assert.ok(errorsFor(missing).includes(`style catalog property is unclassified: ${property}`));
  }
  const border = manifest.styleProperties.find((entry) => entry.property === "border-color");
  const catalogBorder = catalog.entries.find((entry) => entry.name === "border-color");
  assert.equal(border.classification, "exact-cell");
  assert.equal(catalogBorder.semanticColor, "terminal-default");
});

void test("projects reviewed literal tokens without changing family rows", () => {
  const regenerated = reconcileMapping(manifest, inventory, catalog, inventoryDigest);
  for (const [index, token, wildcard, property] of [
    [407, ".items-stretch", ".items-*", "align-items"],
    [409, ".justify-start", ".justify-*", "justify-content"],
  ]) {
    const entry = regenerated.entries[index];
    assert.ok(entry);
    assert.deepEqual(entry.tokens, [token, wildcard]);
    assert.deepEqual(entry.tokenMappings, [
      {
        tokenIndex: 0,
        property,
        classification: "exact-cell",
        route: {
          cell: "cell",
          rich: "cell",
          reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
        },
        diagnostic: {
          code: "SYTUI_STYLE_MAPPING_EXACT_CELL",
          reason: "The namespace has a deterministic cell representation.",
          remedy: "Use the mapped StyleIR value; no capability upgrade is required.",
        },
      },
    ]);
    assert.equal(entry.classification, "unsupported");
    assert.equal(entry.route.cell, "diagnostic");
    assert.equal(entry.route.rich, "diagnostic");
  }

  for (const index of [407, 409]) {
    assert.deepEqual(
      regenerated.entries[index].tokenMappings,
      baselineMapping.entries[index].tokenMappings,
    );
  }

  const list = regenerated.entries[537];
  assert.ok(list);
  assert.deepEqual(list.tokens, [".list-disc", ".list-*"]);
  assert.equal(list.property, null);
  assert.equal(list.propertyResolution, "heterogeneous");
  assert.deepEqual(list.tokenMappings, [
    {
      tokenIndex: 0,
      property: "list-style-type",
      classification: "unsupported",
      route: {
        cell: "diagnostic",
        rich: "diagnostic",
        reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
      },
      diagnostic: {
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        reason: "The namespace has no safe terminal or PaintIR representation.",
        remedy:
          "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
      },
    },
  ]);
  assert.deepEqual(list.route, baselineMapping.entries[537].route);
  assert.deepEqual(list.diagnostic, baselineMapping.entries[537].diagnostic);

  const whitespace = regenerated.entries[1177];
  assert.ok(whitespace);
  assert.deepEqual(whitespace.tokens, [".whitespace-normal", ".whitespace-*"]);
  assert.equal(whitespace.property, "white-space");
  assert.equal(whitespace.tokenMappings, undefined);
  assert.deepEqual(whitespace.route, baselineMapping.entries[1177].route);
  assert.deepEqual(whitespace.diagnostic, baselineMapping.entries[1177].diagnostic);
  assert.equal(canonicalEntryProperty(inventory.entries[537], list.property), null);
  assert.equal(canonicalEntryProperty({ label: ".list-disc" }, null), "list-style-type");
  assert.equal(canonicalEntryProperty(inventory.entries[1177], whitespace.property), "white-space");
  assert.equal(canonicalEntryProperty({ label: ".whitespace-normal" }, null), "white-space");

  const missingTemplateProjection = clone(manifest);
  delete missingTemplateProjection.entries[407].tokenMappings;
  assert.deepEqual(
    reconcileMapping(missingTemplateProjection, inventory, catalog, inventoryDigest),
    manifest,
  );

  const staleHeterogeneousMetadata = clone(manifest);
  staleHeterogeneousMetadata.entries[537].property = "list-style-position";
  staleHeterogeneousMetadata.entries[537].propertyResolution = "invalid";
  delete staleHeterogeneousMetadata.entries[537].tokenMappings;
  assert.deepEqual(
    reconcileMapping(staleHeterogeneousMetadata, inventory, catalog, inventoryDigest),
    manifest,
  );
});

void test("rejects missing, extra, wildcard, duplicate, out-of-range, and malformed projections", () => {
  const invalid = (mutate) => {
    const candidate = clone(manifest);
    mutate(candidate);
    return errorsFor(candidate);
  };

  assert.ok(invalid((candidate) => delete candidate.entries[407].tokenMappings).length > 0);
  assert.ok(
    invalid((candidate) => {
      candidate.entries[0].tokenMappings = candidate.entries[407].tokenMappings;
    }).some((error) => /unsupported tokenMappings\/propertyResolution/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].tokenMappings[0].tokenIndex = 1;
    }).some((error) => /canonical literal token/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].tokenMappings.push({ ...candidate.entries[407].tokenMappings[0] });
    }).some((error) => /duplicate tokenIndex/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].tokenMappings[0].tokenIndex = 2;
    }).some((error) => /out of range/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.utilityNamespaces[0].tokenMappings = candidate.entries[407].tokenMappings;
    }).some((error) => /non-entry metadata/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].tokenMappings[0].unexpected = true;
    }).some((error) => /has unexpected fields/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].tokenMappings[0].property = "flex-direction";
    }).some((error) => /property does not match the canonical literal token/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].property = "align-items";
    }).some((error) => /preserve its fail-closed base mapping/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].tokenMappings[0].route.rich = "diagnostic";
    }).some((error) => /route does not match the canonical literal token/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[407].tokenMappings[0].diagnostic.code = "SYTUI_STYLE_UNSUPPORTED_PROPERTY";
    }).some((error) => /code does not match exact-cell/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      delete candidate.entries[537].propertyResolution;
    }).some((error) => /propertyResolution is not canonical/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[537].propertyResolution = "scalar";
    }).some((error) => /propertyResolution/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[537].property = "list-style-type";
    }).some((error) => /preserve its fail-closed base mapping/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[537].tokenMappings[0].property = "list-style-position";
    }).some((error) => /property does not match the canonical literal token/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[537].tokenMappings[0].classification = "exact-cell";
    }).some((error) => /classification does not match the canonical literal token/u.test(error)),
  );
  const staleListLabel = clone(inventory);
  staleListLabel.entries[537].label = ".list-decimal / .list-*";
  assert.ok(
    errorsFor(manifest, staleListLabel).some((error) =>
      /entries\[537\]\.tokenMappings canonical literal source is stale/u.test(error),
    ),
  );
  const staleListTokens = clone(inventory);
  staleListTokens.entries[537].tokens[1] = ".list-image-*";
  assert.ok(
    errorsFor(manifest, staleListTokens).some((error) =>
      /entries\[537\]\.tokenMappings canonical literal source is stale/u.test(error),
    ),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[1177].property = "text-align";
    }).some((error) => /canonical runtime mapping/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.entries[1177].propertyResolution = "heterogeneous";
    }).some((error) => /unsupported tokenMappings\/propertyResolution/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.utilityNamespaces[0].propertyResolution = "heterogeneous";
    }).some((error) => /non-entry metadata/u.test(error)),
  );
  assert.ok(
    invalid((candidate) => {
      candidate.propertyResolution = "heterogeneous";
    }).some((error) => /root propertyResolution is invalid/u.test(error)),
  );
});

void test("rejects a missing canonical token mapping", () => {
  const mutated = clone(manifest);
  mutated.entries.pop();
  assert.ok(
    errorsFor(mutated).some((error) => /one mapping per canonical inventory entry/u.test(error)),
  );
});

void test("rejects a missing namespace or variant mapping", () => {
  const namespaceMutated = clone(manifest);
  namespaceMutated.utilityNamespaces.pop();
  assert.ok(errorsFor(namespaceMutated).some((error) => /unique canonical namespace/u.test(error)));

  const variantMutated = clone(manifest);
  variantMutated.variants.pop();
  assert.ok(errorsFor(variantMutated).some((error) => /every canonical variant/u.test(error)));
});

void test("rejects source metadata drift in a canonical namespace or variant", () => {
  const namespaceMutated = clone(manifest);
  namespaceMutated.utilityNamespaces[0].kind = "mutated";
  assert.ok(
    errorsFor(namespaceMutated).some((error) =>
      /utilityNamespaces\[0\] does not match/u.test(error),
    ),
  );

  const variantMutated = clone(manifest);
  variantMutated.variants[0].token = "mutated:";
  assert.ok(errorsFor(variantMutated).some((error) => /variants\[0\] does not match/u.test(error)));
});

void test("classifies variants from bounded StyleIR contracts", () => {
  for (const [name, property, dependency, capability] of [
    ["hover", "hover", "state", "mouse"],
    ["focus", "focus", "state", "none"],
    ["motion-safe", "reduced-motion", "reduced-motion", "none"],
    ["motion-reduce", "reduced-motion", "reduced-motion", "none"],
  ]) {
    const mapping = manifest.variants.find((entry) => entry.name === name);
    assert.ok(mapping, name);
    assert.equal(mapping.classification, "semantic-only", name);
    assert.equal(mapping.catalogPrefix, name);
    assert.equal(mapping.property, property);
    assert.equal(mapping.dependency, dependency);
    assert.equal(mapping.requiredCapability, capability);
    assert.equal(mapping.supported, true);
  }

  for (const name of ["@sm"]) {
    const mapping = manifest.variants.find((entry) => entry.name === name);
    assert.ok(mapping, name);
    assert.equal(mapping.classification, "semantic-only", name);
    assert.equal(mapping.supported, true, name);
  }
  for (const name of ["group", "peer", "has", "aria", "supports", "visited", "odd"]) {
    const mapping = manifest.variants.find((entry) => entry.name === name);
    assert.ok(mapping, name);
    assert.equal(mapping.classification, "unsupported", name);
    assert.equal(mapping.supported, false, name);
  }
  const namedContainer = manifest.variants.find((entry) => entry.name === "@sm/main");
  assert.ok(namedContainer);
  assert.equal(namedContainer.catalogPrefix, "@<container-condition>");
  assert.equal(namedContainer.property, "container-width");
  assert.equal(namedContainer.dependency, "container");
  assert.equal(namedContainer.supported, true);

  for (const name of ["before", "print", "portrait"]) {
    const mapping = manifest.variants.find((entry) => entry.name === name);
    assert.ok(mapping, name);
    assert.equal(mapping.classification, "unsupported", name);
    assert.deepEqual(mapping.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
    assert.equal(mapping.supported, false, name);
  }

  const keyframes = expectedVariantMapping(
    { name: "keyframes", kind: "source" },
    catalog.variantInventory,
  );
  assert.equal(keyframes.catalogPrefix, "keyframes");
  assert.equal(keyframes.supported, false);
  assert.equal(keyframes.classification, "unsupported");
  assert.equal(
    matchVariantCatalogVariant({ name: "group-hover", kind: "source" }, catalog.variantInventory)
      ?.supported,
    true,
  );
  assert.equal(
    matchVariantCatalogVariant({ name: "group", kind: "source" }, catalog.variantInventory)
      ?.supported,
    false,
  );
});

void test("classifies adapter-backed timing utilities without admitting discrete behavior", () => {
  for (const namespace of ["transition", "duration", "delay", "ease"]) {
    const mapping = manifest.utilityNamespaces.find((entry) => entry.namespace === namespace);
    assert.ok(mapping, namespace);
    assert.equal(mapping.classification, "conditional-native", namespace);
    assert.equal(mapping.route.cell, "diagnostic", namespace);
    assert.equal(mapping.route.rich, "diagnostic", namespace);
  }
  for (const namespace of ["transition-discrete", "transition-normal"]) {
    const mapping = manifest.utilityNamespaces.find((entry) => entry.namespace === namespace);
    assert.ok(mapping, namespace);
    assert.equal(mapping.classification, "unsupported", namespace);
    assert.equal(mapping.diagnostic.code, "SYTUI_STYLE_UNSUPPORTED_PROPERTY", namespace);
  }
});

void test("keeps every canonical unsupported variant on the stable property diagnostic", () => {
  const unsupported = manifest.variants.filter((entry) => entry.supported === false);
  assert.ok(unsupported.length > 0);
  assert.ok(
    unsupported.every(
      (entry) =>
        entry.classification === "unsupported" &&
        entry.route.cell === "diagnostic" &&
        entry.route.rich === "diagnostic" &&
        entry.diagnostic.code === "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    ),
  );
  assert.ok(
    manifest.variants
      .filter((entry) => entry.supported === true)
      .every((entry) => entry.diagnostic.code !== "SYTUI_STYLE_UNSUPPORTED_PROPERTY"),
  );
});

void test("rejects variant catalog metadata or support claims that drift", () => {
  const capabilityMutated = clone(manifest);
  capabilityMutated.variants.find((entry) => entry.name === "hover").requiredCapability = "none";
  assert.ok(
    errorsFor(capabilityMutated).some((error) =>
      /requiredCapability does not match StyleIR variant catalog/u.test(error),
    ),
  );

  const supportMutated = clone(manifest);
  supportMutated.variants.find((entry) => entry.name === "before").classification = "semantic-only";
  supportMutated.variants.find((entry) => entry.name === "before").route = {
    cell: "semantic",
    rich: "semantic",
    reason: "The value changes terminal state or capability evaluation, not paint geometry.",
  };
  supportMutated.variants.find((entry) => entry.name === "before").diagnostic = {
    code: "SYTUI_STYLE_MAPPING_SEMANTIC_ONLY",
    reason: "The namespace affects state, routing, or selection rather than terminal paint.",
    remedy: "Bind the value to a supported state, capability, or route condition.",
  };
  assert.ok(
    errorsFor(supportMutated).some((error) =>
      /classification does not match StyleIR variant support/u.test(error),
    ),
  );
});

void test("matches effective StyleIR outcomes instead of accepted-but-unlowered properties", () => {
  for (const property of ["display", "outline-width"]) {
    const entry = manifest.styleProperties.find((candidate) => candidate.property === property);
    assert.ok(entry, property);
    assert.equal(entry.classification, "unsupported", property);
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }
  for (const [property, classification, cell] of [
    ["min-width", "exact-cell", "cell"],
    ["font-style", "approximated-cell-fallback", "cell-fallback"],
  ]) {
    const entry = manifest.styleProperties.find((candidate) => candidate.property === property);
    assert.ok(entry, property);
    assert.equal(entry.classification, classification);
    assert.equal(entry.route.cell, cell);
  }
  const direct = manifest.styleProperties.find((entry) => entry.property === "width");
  assert.ok(direct);
  assert.equal(direct.classification, "exact-cell");
  assert.deepEqual(direct.route, {
    cell: "cell",
    rich: "cell",
    reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
  });
});

void test("keeps concrete width tokens aligned with their runtime sizing routes", () => {
  const find = (label) => manifest.entries.find((entry) => entry.label === label);

  for (const label of [".w-px", ".w-screen"]) {
    const entry = find(label);
    assert.ok(entry, label);
    assert.equal(entry.property, "width");
    assert.equal(entry.classification, "approximated-cell-fallback");
    assert.deepEqual(entry.route, {
      cell: "cell-fallback",
      rich: "cell",
      reason: "The bounded cell approximation is explicit; no unsupported rich route is claimed.",
    });
    assert.deepEqual(entry.diagnostic, {
      code: "SYTUI_STYLE_MAPPING_CELL_FALLBACK",
      reason: "Rich detail is retained where available and the cell fallback is explicit.",
      remedy: "Accept the documented cell approximation or request a rich-capable route.",
    });
  }

  for (const label of [
    ".max-w-xs",
    ".max-w-full",
    ".max-w-screen-2xl",
    ".min-w-full",
    ".min-w-max",
    ".min-w-min",
  ]) {
    const entry = find(label);
    assert.ok(entry, label);
    assert.equal(entry.property, label.startsWith(".max-w-") ? "max-width" : "min-width");
    assert.equal(entry.classification, "unsupported");
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }
});

void test("keeps concrete height tokens aligned with their runtime sizing routes", () => {
  const find = (label) => manifest.entries.find((entry) => entry.label === label);

  for (const label of [".h-px", ".h-screen"]) {
    const entry = find(label);
    assert.ok(entry, label);
    assert.equal(entry.property, "height");
    assert.equal(entry.classification, "approximated-cell-fallback");
    assert.deepEqual(entry.route, {
      cell: "cell-fallback",
      rich: "cell",
      reason: "The bounded cell approximation is explicit; no unsupported rich route is claimed.",
    });
    assert.deepEqual(entry.diagnostic, {
      code: "SYTUI_STYLE_MAPPING_CELL_FALLBACK",
      reason: "Rich detail is retained where available and the cell fallback is explicit.",
      remedy: "Accept the documented cell approximation or request a rich-capable route.",
    });
  }

  for (const label of [
    ".max-h-0",
    ".max-h-full",
    ".max-h-px",
    ".max-h-screen",
    ".min-h-full",
    ".min-h-screen",
  ]) {
    const entry = find(label);
    assert.ok(entry, label);
    assert.equal(entry.property, label.startsWith(".max-h-") ? "max-height" : "min-height");
    assert.equal(entry.classification, "unsupported");
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }
});

void test("maps exact property exceptions without widening routes", () => {
  for (const [label, property] of [
    [".contents", "display"],
    [".no-underline", "text-decoration-line"],
  ]) {
    const source = inventory.entries.find((entry) => entry.label === label);
    const entry = manifest.entries.find((candidate) => candidate.label === label);
    assert.ok(source, label);
    assert.ok(entry, label);
    assert.equal(canonicalEntryProperty(source, entry.property), property, label);
    assert.equal(entry.property, property, label);
    assert.equal(entry.classification, "unsupported", label);
    assert.deepEqual(
      entry.route,
      {
        cell: "diagnostic",
        rich: "diagnostic",
        reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
      },
      label,
    );
    assert.equal(entry.diagnostic.code, "SYTUI_STYLE_UNSUPPORTED_PROPERTY", label);
  }

  assert.equal(
    canonicalEntryProperty({ label: ".contents-extra" }, "flex-direction"),
    "flex-direction",
  );
  assert.equal(
    canonicalEntryProperty({ label: ".no-underline-extra" }, "text-align"),
    "text-align",
  );
});

void test("maps canonical gap-zero entries to the retained gap route", () => {
  const find = (label) => manifest.entries.find((entry) => entry.label === label);

  for (const label of [".gap-0 / .gap-*", ".gap-0"]) {
    const source = inventory.entries.find((entry) => entry.label === label);
    const entry = find(label);
    assert.ok(source, label);
    assert.ok(entry, label);
    assert.equal(canonicalEntryProperty(source, entry.property), "gap");
    assert.equal(entry.property, "gap");
    assert.equal(entry.classification, "exact-cell");
    assert.deepEqual(entry.route, {
      cell: "cell",
      rich: "cell",
      reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
    });
  }

  for (const label of [".gap-px", ".gap-x-0", ".gap-x-px", ".gap-y-0", ".gap-y-px"]) {
    const entry = find(label);
    assert.ok(entry, label);
    assert.equal(entry.classification, "unsupported", label);
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }
});

void test("maps non-identity opacity tokens only to the composited PaintIR route", () => {
  for (const label of [".opacity-0", ".opacity-10", ".opacity-25", ".opacity-50", ".opacity-75"]) {
    const entry = manifest.entries.find((candidate) => candidate.label === label);
    assert.ok(entry, label);
    assert.equal(entry.property, "opacity", label);
    assert.equal(entry.classification, "approximated-cell-fallback", label);
    // Cells pre-blend the opacity against the backdrop; rich routes keep the typed alpha.
    assert.deepEqual(entry.route, {
      cell: "cell-fallback",
      rich: "paintir",
      reason: "The typed PaintIR intent retains its explicit cell fallback.",
    });
  }
});

void test("classifies the canonical opacity entry as composited-media only", () => {
  const entry = catalog.entries.find((candidate) => candidate.name === "opacity");
  assert.ok(entry);
  assert.equal(entry.capability, "composited-media");
  assert.equal(entry.cellOutcome, "unsupported");
  assert.equal(entry.richOutcome, "composited-media");
  assert.deepEqual(expectedCatalogMapping(entry), {
    classification: "exact-rich",
    route: {
      cell: "diagnostic",
      rich: "paintir",
      reason: "StyleIR retains this namespace as a typed PaintIR intent.",
    },
  });
});

void test("maps opacity-100 to an exact no-op route", () => {
  const entry = manifest.entries.find((candidate) => candidate.label === ".opacity-100");
  assert.ok(entry);
  assert.equal(entry.property, "opacity");
  assert.equal(entry.classification, "exact-cell");
  assert.deepEqual(entry.route, {
    cell: "cell",
    rich: "cell",
    reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
  });
});

void test("maps retained terminal aliases without stealing text colors", () => {
  const findEntry = (label) => manifest.entries.find((entry) => entry.label === label);
  const findNamespace = (namespace) =>
    manifest.utilityNamespaces.find((entry) => entry.namespace === namespace);

  for (const [label, property] of [
    [".truncate", "text-overflow"],
    [".underline", "text-decoration"],
    [".italic", "font-style"],
  ]) {
    const entry = findEntry(label);
    assert.ok(entry, label);
    assert.equal(entry.property, property);
    assert.equal(entry.classification, "exact-cell");
    assert.deepEqual(entry.route, {
      cell: "cell",
      rich: "cell",
      reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
    });
  }

  for (const [namespace, property] of [
    ["truncate", "text-overflow"],
    ["underline", "text-decoration"],
  ]) {
    const entry = findNamespace(namespace);
    assert.ok(entry, namespace);
    assert.equal(entry.property, property);
    assert.equal(entry.classification, "exact-cell");
  }

  const textColor = findEntry(".text-red-500");
  assert.ok(textColor, ".text-red-500");
  assert.equal(textColor.property, "color");
  assert.equal(textColor.classification, "exact-cell");
});

void test("generates only the supported terminal flex direction aliases", () => {
  const generated = reconcileMapping(manifest, inventory, catalog, inventoryDigest);
  const generatedEntries = new Map(generated.entries.map((entry) => [entry.label, entry]));
  const generatedNamespaces = new Map(
    generated.utilityNamespaces.map((entry) => [entry.namespace, entry]),
  );

  for (const [label, utility] of [
    [".flex-row", "flex-row"],
    [".flex-col", "flex-col"],
  ]) {
    for (const mapping of [generatedEntries.get(label), generatedNamespaces.get(utility)]) {
      assert.ok(mapping, label);
      assert.equal(mapping.property, "flex-direction");
      assert.equal(mapping.classification, "exact-cell");
      assert.equal(mapping.route.cell, "cell");
      assert.equal(mapping.route.rich, "cell");
    }
  }

  for (const [label, utility] of [
    [".flex-row-reverse", "flex-row-reverse"],
    [".flex-col-reverse", "flex-col-reverse"],
  ]) {
    for (const mapping of [generatedEntries.get(label), generatedNamespaces.get(utility)]) {
      assert.ok(mapping, label);
      assert.equal(mapping.property, "flex-direction");
      assert.equal(mapping.classification, "unsupported");
      assert.equal(mapping.route.cell, "diagnostic");
      assert.equal(mapping.route.rich, "diagnostic");
    }
  }
});

void test("keeps grouped whitespace inventory entries on the diagnostic route", () => {
  const entry = manifest.entries.find(
    (candidate) => candidate.label === ".whitespace-normal / .whitespace-*",
  );
  assert.ok(entry);
  assert.equal(entry.classification, "unsupported");
  assert.deepEqual(entry.route, {
    cell: "diagnostic",
    rich: "diagnostic",
    reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
  });
});

void test("binds concrete border, background, and axis-padding entries to their utility routes", () => {
  const find = (label) => manifest.entries.find((entry) => entry.label === label);
  for (const [label, property, classification] of [
    [".border-blue-50", "border-color", "exact-cell"],
    [".bg-blue-50", "background-color", "exact-cell"],
    [".px-2", "padding-inline", "exact-cell"],
    [".py-2", "padding-block", "exact-cell"],
    [".pt-2", "padding-top", "exact-cell"],
    [".min-w-0", "min-width", "exact-cell"],
    [".min-h-0", "min-height", "exact-cell"],
    [".rounded-xl", "border-radius", "approximated-cell-fallback"],
  ]) {
    const entry = find(label);
    assert.ok(entry, label);
    assert.equal(entry.property, property, label);
    assert.equal(entry.classification, classification, label);
  }
});

void test("keeps utility namespaces rejected by the public route diagnostic", () => {
  for (const namespace of ["pe", "ps", "z"]) {
    const entry = manifest.utilityNamespaces.find((candidate) => candidate.namespace === namespace);
    assert.ok(entry, namespace);
    assert.equal(entry.classification, "unsupported", namespace);
    assert.equal(entry.route.cell, "diagnostic", namespace);
    assert.equal(entry.route.rich, "diagnostic", namespace);
    assert.equal(entry.diagnostic.code, "SYTUI_STYLE_UNSUPPORTED_PROPERTY", namespace);
  }
});

void test("keeps unsupported concrete color and opacity aliases diagnostic", () => {
  const find = (label) => manifest.entries.find((entry) => entry.label === label);
  for (const [label, property] of [
    [".bg-current", "background-color"],
    [".bg-opacity-10", "background-opacity"],
    [".border-transparent", "border-color"],
    [".border-current", "border-color"],
    [".border-opacity-0", "border-opacity"],
    [".border-opacity-25 / border-*-#", "border-opacity"],
    [".text-transparent", "color"],
    [".text-current", "color"],
    [".text-opacity-10", "text-opacity"],
    [".border-*-# / .border-t-2", "border-width"],
  ]) {
    const entry = find(label);
    assert.ok(entry, label);
    assert.equal(entry.property, property);
    assert.equal(entry.classification, "unsupported", label);
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }
});

void test("maps the exact transparent background keyword to the cell no-paint route", () => {
  const entry = manifest.entries.find((candidate) => candidate.label === ".bg-transparent");
  assert.ok(entry);
  assert.equal(entry.property, "background-color");
  assert.equal(entry.classification, "exact-cell");
  assert.deepEqual(entry.route, {
    cell: "cell",
    rich: "cell",
    reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
  });
  assert.equal(entry.diagnostic.code, "SYTUI_STYLE_MAPPING_EXACT_CELL");
});

void test("rejects unsupported StyleIR entries claiming rich or cell routes", () => {
  for (const property of ["transform"]) {
    const entry = manifest.styleProperties.find((candidate) => candidate.property === property);
    assert.ok(entry, property);
    assert.equal(entry.classification, "unsupported", property);
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }

  const mutated = clone(manifest);
  const entry = mutated.styleProperties.find((candidate) => candidate.property === "transform");
  assert.ok(entry);
  entry.route.rich = "paintir";
  assert.ok(
    errorsFor(mutated).some((error) =>
      /unsupported StyleIR entry cannot claim a route/u.test(error),
    ),
  );

  const tokenMutated = clone(manifest);
  const tokenEntry = tokenMutated.entries.find((candidate) => candidate.property === "transform");
  assert.ok(tokenEntry);
  tokenEntry.route.rich = "paintir";
  assert.ok(
    errorsFor(tokenMutated).some((error) =>
      /unsupported StyleIR entry cannot claim a route/u.test(error),
    ),
  );
});

void test("rejects a stale canonical mapping digest", () => {
  const mutated = clone(manifest);
  mutated.styleProperties[0].diagnostic.reason = "changed";
  assert.ok(errorsFor(mutated).some((error) => /mappingDigest is stale/u.test(error)));
});

void test("rejects duplicated canonical labels and silent diagnostics", () => {
  const mutated = clone(manifest);
  mutated.entries[1].label = mutated.entries[0].label;
  assert.ok(errorsFor(mutated).some((error) => /label is duplicated/u.test(error)));

  const unsupported = mutated.styleProperties.find(
    (entry) => entry.classification === "unsupported",
  );
  assert.ok(unsupported);
  unsupported.route.cell = "cell";
  assert.ok(errorsFor(mutated).some((error) => /unsupported mappings must diagnose/u.test(error)));
});

void test("distinguishes typed rich routes from unsupported Tailwind payload syntax", () => {
  for (const [property, classification, cell] of [
    ["background-gradient", "approximated-cell-fallback", "cell-fallback"],
    ["box-shadow", "exact-rich", "diagnostic"],
  ]) {
    const row = manifest.styleProperties.find((entry) => entry.property === property);
    assert.ok(row, property);
    assert.equal(row.classification, classification);
    assert.equal(row.route.rich, "paintir");
    assert.equal(row.route.cell, cell);
    assert.deepEqual(row.requiredCapabilities, ["composited-media"]);
    const falseCell = clone(manifest);
    falseCell.styleProperties.find((entry) => entry.property === property).route.cell = "cell";
    assert.ok(errorsFor(falseCell).some((error) => /route/u.test(error)));
  }
});

void test("admits only gradient and shadow utilities that lower to typed rich paint", () => {
  const entry = (label) => manifest.entries.find((candidate) => candidate.label === label);
  for (const label of [
    ".bg-gradient-to-r",
    ".bg-gradient-to-tl",
    ".from-black",
    ".via-blue-100",
    ".to-white",
    ".shadow",
    ".shadow-md",
    ".shadow-inner",
  ]) {
    const row = entry(label);
    assert.ok(row, label);
    assert.notEqual(row.classification, "unsupported", label);
    assert.equal(row.route.rich, "paintir", label);
  }
  // `shadow-none` is the default: no shadow is the exact cell value, not a rich intent.
  assert.equal(entry(".shadow-none").classification, "exact-cell");
  // `.from-black` sits under the upstream Forms category; it is still a gradient stop.
  assert.equal(entry(".from-black").property, "background-gradient");
  // No opaque rich literal, legacy outline preset, and a mis-categorized inset utility.
  for (const label of [".from-current", ".to-transparent", ".shadow-outline", ".top-1"]) {
    const row = entry(label);
    assert.ok(row, label);
    assert.equal(row.classification, "unsupported", label);
    assert.equal(row.route.rich, "diagnostic", label);
  }
});

void test("retained property support does not advertise unsupported utility spellings", () => {
  for (const name of ["pointer-events-none", "pointer-events-auto", "text-ellipsis", "text-clip"]) {
    const row =
      manifest.utilityNamespaces.find((entry) => entry.namespace === name) ??
      manifest.entries.find((entry) => entry.label === `.${name}`);
    assert.ok(row, name);
    assert.equal(row.classification, "unsupported", name);
    assert.equal(row.route.cell, "diagnostic", name);
  }
});

void test("records authored typography, radii and basis as the routes the compiler lowers", () => {
  const entry = (label) => manifest.entries.find((candidate) => candidate.label === label);
  const namespace = (name) => manifest.utilityNamespaces.find((row) => row.namespace === name);
  const routeOf = (row) => `${row.classification} ${row.route.cell}/${row.route.rich}`;
  // Weights, mono family and display sizes keep typed paint beside a degraded cell render.
  for (const [label, property] of [
    [".font-thin", "font-weight"],
    [".font-extralight", "font-weight"],
    [".font-black", "font-weight"],
    [".font-mono", "font-family"],
    [".text-2xl", "font-size"],
    [".text-9xl", "font-size"],
    [".rounded-xl", "border-radius"],
    [".rounded-t-xl", "border-radius"],
    [".shadow-md", "box-shadow"],
  ]) {
    const row = entry(label);
    assert.ok(row, label);
    assert.equal(row.property, property, label);
    assert.equal(routeOf(row), "approximated-cell-fallback cell-fallback/paintir", label);
  }
  // The initial typography is the cell value, so spelling it out is exact on every route.
  for (const [label, property] of [
    [".font-normal", "font-weight"],
    [".font-sans", "font-family"],
    [".text-xs", "font-size"],
    [".text-xl", "font-size"],
    [".not-italic", "font-style"],
    [".shadow-none", "box-shadow"],
  ]) {
    const row = entry(label);
    assert.ok(row, label);
    assert.equal(row.property, property, label);
    assert.equal(routeOf(row), "exact-cell cell/cell", label);
  }
  // Spellings the compiler still rejects stay explicit diagnostics.
  for (const label of [".font-serif", ".font-hairline"]) {
    assert.equal(entry(label).classification, "unsupported", label);
  }
  assert.equal(routeOf(namespace("font")), "approximated-cell-fallback cell-fallback/paintir");
  assert.equal(routeOf(namespace("text")), "approximated-cell-fallback cell-fallback/paintir");
  assert.equal(routeOf(namespace("basis-auto")), "exact-cell cell/cell");
  // `.border-*-# / .border-t-2` mixes a pattern with one concrete utility.
  const mixed = entry(".border-*-# / .border-t-2");
  assert.equal(mixed.classification, "unsupported");
  assert.deepEqual(
    mixed.tokenMappings.map(({ tokenIndex, property, classification }) => ({
      tokenIndex,
      property,
      classification,
    })),
    [{ tokenIndex: 1, property: "border-top-width", classification: "exact-cell" }],
  );
});
