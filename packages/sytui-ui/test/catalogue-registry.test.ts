import { describe, expect, it } from "vitest";

import {
  buildCatalogue,
  CATALOGUE,
  CATALOGUE_HASH,
  CATALOGUE_MANIFEST,
  CATALOGUE_REVISION,
  catalogueCanonicalJson,
  catalogueHash,
  getCatalogueComponent,
  verifyCatalogueHash,
} from "../src/index.ts";

describe("versioned component catalogue", () => {
  it("keeps a deterministic revision and canonical integrity hash", () => {
    expect(CATALOGUE_REVISION).toMatch(/^\d+\.\d+$/u);
    expect(CATALOGUE_HASH).toMatch(/^[0-9a-f]{64}$/u);
    expect(CATALOGUE_MANIFEST.revision).toBe(CATALOGUE_REVISION);
    expect(CATALOGUE_MANIFEST.hash).toBe(CATALOGUE_HASH);
    expect(catalogueCanonicalJson(CATALOGUE, CATALOGUE_REVISION)).toBe(
      catalogueCanonicalJson([...CATALOGUE].toReversed(), CATALOGUE_REVISION),
    );
    expect(catalogueHash(CATALOGUE, CATALOGUE_REVISION)).toBe(CATALOGUE_HASH);
    expect(verifyCatalogueHash()).toBe(true);
    expect(verifyCatalogueHash({ ...CATALOGUE_MANIFEST, hash: "0".repeat(64) })).toBe(false);
    expect(verifyCatalogueHash({ ...CATALOGUE_MANIFEST, revision: "0.2" })).toBe(false);
  });

  it("freezes complete metadata and executes every component example", () => {
    expect(CATALOGUE.length).toBeGreaterThanOrEqual(79);
    expect(Object.isFrozen(CATALOGUE)).toBe(true);
    for (const entry of CATALOGUE) {
      expect(entry.name).not.toBe("");
      expect(entry.component).toEqual(expect.any(Function));
      expect(entry.props.length).toBeGreaterThan(0);
      expect(entry.states.length).toBeGreaterThan(0);
      expect(entry.examples.length).toBeGreaterThan(0);
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.props)).toBe(true);
      expect(Object.isFrozen(entry.states)).toBe(true);
      expect(Object.isFrozen(entry.examples)).toBe(true);
      for (const example of entry.examples) {
        expect(example.source).toContain(`<${entry.name}`);
        expect(typeof example.render().kind).toBe("string");
      }
    }
  });

  it("builds the same sorted public manifest and resolves aliases", () => {
    const rebuilt = buildCatalogue(CATALOGUE);
    expect(rebuilt.hash).toBe(CATALOGUE_HASH);
    expect(rebuilt.components.map(({ name }) => name)).toEqual(
      [...CATALOGUE].map(({ name }) => name).toSorted(),
    );
    expect(getCatalogueComponent("Image")?.name).toBe("Image");
    expect(getCatalogueComponent("DocumentEditorView")?.name).toBe("DocumentEditor");
    expect(getCatalogueComponent("does-not-exist")).toBeUndefined();
  });
});
