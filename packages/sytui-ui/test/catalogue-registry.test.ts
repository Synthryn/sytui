import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COMPONENT_CATALOGUE_METADATA_CONTRACT_ID,
  COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE,
  COMPONENT_CATALOGUE_METADATA,
  COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM,
  COMPONENT_CATALOGUE_METADATA_HASH,
  COMPONENT_CATALOGUE_METADATA_REVISION,
} from "@sytui/spec";

import {
  buildCatalogue,
  CATALOGUE,
  CATALOGUE_HASH,
  CATALOGUE_MANIFEST,
  CATALOGUE_RECIPE_PRECEDENCE,
  CATALOGUE_REVISION,
  CATALOGUE_TRUSTED_HASHES,
  catalogueCanonicalJson,
  catalogueHash,
  getCatalogueComponent,
  getCatalogueContract,
  verifyCatalogueHash,
} from "../src/index.ts";
import { DRAWER_PROPS } from "../src/catalogue/public-props.ts";
import { Markdown } from "../src/markdown.ts";
import { queryElements, renderNative, textOf } from "./helpers.ts";

function catalogueProps(name: string): readonly string[] {
  const entry = getCatalogueComponent(name);
  if (entry === undefined) throw new Error(`missing catalogue component ${name}`);
  return entry.props;
}

function firstExample(name: string) {
  const example = getCatalogueComponent(name)?.examples[0];
  if (example === undefined) throw new Error(`missing catalogue example: ${name}`);
  return example;
}

function exampleText(name: string): string {
  return textOf(firstExample(name).render());
}

const HISTORICAL_CATALOGUE = JSON.parse(
  readFileSync(
    new URL("../../../spec/sytui/component-catalogue-0.24.json", import.meta.url),
    "utf8",
  ),
) as unknown;

function runtimeWithExampleProps(props: Readonly<Record<string, unknown>>): unknown {
  return {
    ...CATALOGUE_MANIFEST,
    components: CATALOGUE_MANIFEST.components.map((entry, index) =>
      index === 0
        ? {
            ...entry,
            examples: entry.examples.map((example, exampleIndex) =>
              exampleIndex === 0 ? { ...example, props } : example,
            ),
          }
        : entry,
    ),
  };
}

function wideObject(depth: number, width: number): Record<string, unknown> {
  if (depth === 0) return {};
  const value: Record<string, unknown> = {};
  for (let index = 0; index < width; index += 1) {
    value[`child${index}`] = wideObject(depth - 1, width);
  }
  return value;
}

function expectArray(value: unknown): asserts value is readonly unknown[] {
  expect(Array.isArray(value)).toBe(true);
}

function expectRecord(value: unknown): asserts value is Record<string, unknown> {
  expect(typeof value).toBe("object");
  expect(value).not.toBeNull();
  expect(Array.isArray(value)).toBe(false);
}

describe("versioned component catalogue", () => {
  it("publishes distinct, human-use descriptions instead of tautological labels", () => {
    const descriptions = new Set<string>();
    for (const { name, description } of CATALOGUE) {
      expect(description).not.toBe(`${name} component.`);
      expect(description.length).toBeGreaterThan(30);
      expect(descriptions.has(description)).toBe(false);
      descriptions.add(description);
    }
    expect(descriptions.size).toBe(CATALOGUE.length);
  });

  it("keeps the generated Drawer reference sourced from its public props", () => {
    expect(catalogueProps("Drawer")).toEqual(DRAWER_PROPS);
  });

  it("publishes public primitive, header, and LogView alias metadata", () => {
    expect(getCatalogueComponent("Spacer")).toMatchObject({
      props: ["style", "className"],
      examples: [{ props: { className: "grow" }, source: '<Spacer className="grow" />' }],
      contract: { parts: ["root"], semantics: ["region"] },
    });
    expect(getCatalogueComponent("ScrollBarCorner")).toMatchObject({
      props: ["semantics"],
      contract: { parts: ["root"], semantics: ["separator"] },
    });
    expect(getCatalogueComponent("DataGridColumnHeader")).toMatchObject({
      props: [
        "column",
        "viewportColumns",
        "compact",
        "disabled",
        "focusable",
        "resizeCommandId",
        "resizeStep",
        "label",
      ],
      examples: [
        {
          props: {
            column: { id: "name", label: "Name", width: "content", resizable: true },
            viewportColumns: 80,
          },
        },
      ],
      contract: {
        parts: ["root", "content", "resizeHandle"],
        semantics: ["columnheader", "separator"],
      },
    });

    const logViewer = getCatalogueComponent("LogViewer");
    expect(getCatalogueComponent("LogView")).toBe(logViewer);
    expect(logViewer?.aliases).toContain("LogView");
    expect(logViewer?.props).toContain("selectable");
    expect(logViewer?.props).toContain("noColor");
    expect(getCatalogueContract("LogView")).toEqual(getCatalogueContract("LogViewer"));
  });

  it("keeps a deterministic revision and canonical integrity hash", () => {
    expect(CATALOGUE_REVISION).toMatch(/^\d+\.\d+$/u);
    expect(CATALOGUE_HASH).toMatch(/^[0-9a-f]{64}$/u);
    expect(CATALOGUE_MANIFEST.revision).toBe(CATALOGUE_REVISION);
    expect(CATALOGUE_MANIFEST.hash).toBe(CATALOGUE_HASH);
    expect(CATALOGUE_TRUSTED_HASHES[CATALOGUE_REVISION]).toBe(CATALOGUE_HASH);
    expect(catalogueCanonicalJson(CATALOGUE, CATALOGUE_REVISION)).toBe(
      catalogueCanonicalJson([...CATALOGUE].toReversed(), CATALOGUE_REVISION),
    );
    expect(catalogueHash(CATALOGUE, CATALOGUE_REVISION)).toBe(CATALOGUE_HASH);
    expect(verifyCatalogueHash()).toBe(true);
    expect(verifyCatalogueHash({ ...CATALOGUE_MANIFEST, hash: "0".repeat(64) })).toBe(false);
    expect(verifyCatalogueHash({ ...CATALOGUE_MANIFEST, revision: "0.31" })).toBe(false);
    expect(
      verifyCatalogueHash({
        ...CATALOGUE_MANIFEST,
        components: CATALOGUE_MANIFEST.components.map((entry) => ({
          ...entry,
          contract: { ...entry.contract, parts: ["tampered"] },
        })),
      }),
    ).toBe(false);
  });

  it("verifies the frozen 0.24 schema and preserves its original digest", () => {
    expect(verifyCatalogueHash(HISTORICAL_CATALOGUE)).toBe(true);
    expect(HISTORICAL_CATALOGUE).toMatchObject({
      hash: CATALOGUE_TRUSTED_HASHES["0.24"],
      revision: "0.24",
    });
    expect(
      verifyCatalogueHash({
        ...CATALOGUE_MANIFEST,
        revision: "0.24",
        hash: CATALOGUE_TRUSTED_HASHES["0.24"],
      }),
    ).toBe(false);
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
        expect(Object.isFrozen(example.props)).toBe(true);
        expect(typeof example.render().kind).toBe("string");
      }
    }
  });

  it("renders the published ResponsiveShell and Tooltip example text", () => {
    const responsiveShellText = exampleText("ResponsiveShell");
    expect(responsiveShellText).toContain("Navigation");
    expect(responsiveShellText).toContain("Build dashboard");
    expect(exampleText("Tooltip")).toContain("More details");
  });

  it("renders the Button example with the label its usage source shows", () => {
    const example = firstExample("Button");

    expect(example.source).toContain("Run build");
    expect(example.props).toMatchObject({ children: "Run build", commandId: "build.run" });
    expect(textOf(example.render())).toBe("Run build");
  });

  it("renders the ContextMenu example as a visible, openable trigger over real actions", () => {
    const example = firstExample("ContextMenu");
    const root = example.render();
    const triggers = queryElements(root, (element) => "bindings" in element.props);

    expect(textOf(root)).toContain("Build actions");
    expect(root.props.semantics).toMatchObject({ role: "region", state: { expanded: false } });
    expect(triggers).toHaveLength(1);
    expect(triggers[0]?.props.bindings).toEqual([
      expect.objectContaining({ commandId: "context-menu.open", disabled: false }),
    ]);
    expect(example.props.items).toEqual([
      expect.objectContaining({ label: "Run build", commandId: "build.run" }),
      expect.objectContaining({ label: "Cancel build", commandId: "build.cancel" }),
    ]);
  });

  it("deep-freezes nested example arrays and objects", () => {
    const first = CATALOGUE[0];
    const nestedProps = { nested: [Object.freeze({ value: { label: "nested" } })] };
    const manifest = buildCatalogue(
      [
        {
          ...first,
          name: "NestedFreeze",
          examples: [
            {
              ...first.examples[0],
              id: "nested",
              title: "NestedFreeze",
              source: "<NestedFreeze />",
              props: nestedProps,
            },
          ],
        },
      ],
      "0.25",
    );
    const props = manifest.components[0]?.examples[0]?.props;
    expect(props).toBeDefined();
    expect(Object.isFrozen(props)).toBe(true);
    const nested = props?.nested;
    expectArray(nested);
    expect(Object.isFrozen(nested)).toBe(true);
    const item = nested[0];
    expect(item).toBeDefined();
    expect(Object.isFrozen(item)).toBe(true);
    expectRecord(item);
    expect(Object.isFrozen(item.value)).toBe(true);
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

  it("keeps the executable TypeScript catalogue aligned with the portable metadata projection", () => {
    expect(CATALOGUE_REVISION).toBe(COMPONENT_CATALOGUE_METADATA_REVISION);
    expect(CATALOGUE_HASH).toBe(COMPONENT_CATALOGUE_METADATA_HASH);
    expect(CATALOGUE).toHaveLength(COMPONENT_CATALOGUE_METADATA.length);
    for (const [index, entry] of CATALOGUE.entries()) {
      const metadata = COMPONENT_CATALOGUE_METADATA[index];
      expect(metadata).toBeDefined();
      expect({
        name: entry.name,
        aliases: entry.aliases,
        group: entry.group,
        description: entry.description,
        props: entry.props,
        states: entry.states,
        parts: entry.contract.parts,
        dataAttributes: entry.contract.dataAttributes,
        events: entry.contract.events,
        semantics: entry.contract.semantics,
        recipes: {
          default: entry.contract.defaultRecipe,
          precedence: entry.contract.recipePrecedence,
        },
        examples: entry.examples.map(({ id, props, source, title }) => ({
          id,
          props,
          source,
          title,
        })),
      }).toEqual(metadata);
      expect(Object.isFrozen(metadata)).toBe(true);
      expect(Object.isFrozen(metadata.aliases)).toBe(true);
      expect(Object.isFrozen(metadata.props)).toBe(true);
      expect(Object.isFrozen(metadata.states)).toBe(true);
      expect(Object.isFrozen(metadata.parts)).toBe(true);
      expect(Object.isFrozen(metadata.dataAttributes)).toBe(true);
      expect(Object.isFrozen(metadata.events)).toBe(true);
      expect(Object.isFrozen(metadata.semantics)).toBe(true);
      expect(Object.isFrozen(metadata.recipes)).toBe(true);
      expect(Object.isFrozen(metadata.recipes.precedence)).toBe(true);
      expect(Object.isFrozen(metadata.examples)).toBe(true);
      for (const example of metadata.examples) expect(Object.isFrozen(example.props)).toBe(true);
    }
  });

  it("includes descriptions and examples in the canonical digest", () => {
    const first = CATALOGUE[0];
    const changedDescription = [{ ...first, description: "changed" }, ...CATALOGUE.slice(1)];
    const changedExample = [
      { ...first, examples: [{ ...first.examples[0], title: "changed" }] },
      ...CATALOGUE.slice(1),
    ];
    expect(catalogueHash(changedDescription, CATALOGUE_REVISION)).not.toBe(CATALOGUE_HASH);
    expect(catalogueHash(changedExample, CATALOGUE_REVISION)).not.toBe(CATALOGUE_HASH);
  });

  it("validates unknown and persisted manifest input without throwing", () => {
    expect(verifyCatalogueHash(null)).toBe(false);
    expect(verifyCatalogueHash({ ...CATALOGUE_MANIFEST, unknown: true })).toBe(false);
    expect(
      verifyCatalogueHash({
        ...CATALOGUE_MANIFEST,
        components: CATALOGUE_MANIFEST.components.map((entry) => ({
          ...entry,
          contract: { ...entry.contract, unknown: true },
        })),
      }),
    ).toBe(false);
    expect(
      verifyCatalogueHash({
        contractId: COMPONENT_CATALOGUE_METADATA_CONTRACT_ID,
        revision: COMPONENT_CATALOGUE_METADATA_REVISION,
        hashAlgorithm: COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM,
        digestScope: COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE,
        hash: COMPONENT_CATALOGUE_METADATA_HASH,
        components: COMPONENT_CATALOGUE_METADATA,
      }),
    ).toBe(true);
  });

  it.each([
    ["toJSON function", { toJSON: () => ({}) }],
    [
      "toJSON getter",
      (() => {
        const value: Record<string, unknown> = {};
        Object.defineProperty(value, "toJSON", {
          configurable: true,
          enumerable: true,
          get: () => {
            throw new Error("toJSON getter must not run");
          },
        });
        return value;
      })(),
    ],
  ])("rejects %s without invoking it", (_label, props) => {
    expect(() => verifyCatalogueHash(runtimeWithExampleProps(props))).not.toThrow();
    expect(verifyCatalogueHash(runtimeWithExampleProps(props))).toBe(false);
  });

  it("rejects hidden, symbol, accessor, and proxy-like own properties", () => {
    const hidden = { ...CATALOGUE_MANIFEST };
    Object.defineProperty(hidden, "hidden", { configurable: true, value: true });
    expect(verifyCatalogueHash(hidden)).toBe(false);

    const symbol = { ...CATALOGUE_MANIFEST };
    Object.defineProperty(symbol, Symbol("hidden"), { configurable: true, value: true });
    expect(verifyCatalogueHash(symbol)).toBe(false);

    const accessor = { ...CATALOGUE_MANIFEST };
    Object.defineProperty(accessor, "revision", {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error("revision getter must not run");
      },
    });
    expect(() => verifyCatalogueHash(accessor)).not.toThrow();
    expect(verifyCatalogueHash(accessor)).toBe(false);

    const proxy = new Proxy(CATALOGUE_MANIFEST, {
      get: () => {
        throw new Error("proxy getter must not run");
      },
    });
    expect(() => verifyCatalogueHash(proxy)).not.toThrow();
    expect(verifyCatalogueHash(proxy)).toBe(false);
  });

  it("enforces one aggregate budget and rejects shared JSON graphs", () => {
    expect(verifyCatalogueHash(runtimeWithExampleProps(wideObject(5, 8)))).toBe(false);
    expect(
      verifyCatalogueHash(runtimeWithExampleProps({ payload: "x".repeat(2 * 1024 * 1024) })),
    ).toBe(false);

    const shared = { value: "shared" };
    expect(
      verifyCatalogueHash(
        runtimeWithExampleProps({
          left: shared,
          right: shared,
        }),
      ),
    ).toBe(false);
  });

  it("rejects duplicate component names and aliases", () => {
    const first = CATALOGUE[0];
    expect(() => buildCatalogue([first, { ...first }])).toThrow(/names must be unique/u);
    expect(() =>
      buildCatalogue([first, { ...first, name: "AliasDuplicate", aliases: [first.name] }]),
    ).toThrow(/aliases must be unique/u);
  });

  it("publishes the complete S16 follow-up contracts", () => {
    expect(getCatalogueComponent("Avatar")?.contract).toMatchObject({
      parts: ["root", "image", "fallback", "status", "badge"],
      semantics: ["region"],
      events: ["update"],
    });
    expect(getCatalogueComponent("Combobox")?.contract).toMatchObject({
      parts: [
        "root",
        "query",
        "input",
        "content",
        "item",
        "empty",
        "loading",
        "error",
        "popover",
        "panel",
        "backdrop",
      ],
      semantics: ["combobox", "textbox", "dialog", "listbox", "option", "status"],
      events: ["open", "close", "focus", "blur", "input", "change", "select"],
    });
    expect(getCatalogueComponent("RadioGroup")?.contract).toMatchObject({
      parts: ["root", "group", "item", "indicator", "label"],
      semantics: ["region", "radio"],
      events: ["activate", "focus", "blur", "select", "change"],
    });
    expect(getCatalogueComponent("Switch")?.contract).toMatchObject({
      parts: ["root", "track", "thumb", "label"],
      semantics: ["switch"],
      events: ["activate", "focus", "blur", "change"],
    });
  });

  it("publishes the exact rich-content input names", () => {
    expect(catalogueProps("RichText")).toEqual([
      "runs",
      "spans",
      "label",
      "children",
      "selectable",
      "selection",
      "search",
    ]);
    expect(catalogueProps("CodeBlock")).toEqual([
      "code",
      "language",
      "label",
      "maxLines",
      "columns",
      "wrap",
      "lineNumberStart",
      "linePrefix",
      "showLineNumbers",
      "selectable",
      "focusCommandId",
      "offsetColumn",
      "offsetRow",
      "copyCommandId",
      "partStyles",
      "truncated",
      "highlighter",
      "noColor",
    ]);
    expect(catalogueProps("Markdown")).toEqual([
      "source",
      "chunks",
      "controller",
      "label",
      "emptyLabel",
      "streaming",
      "highlighter",
      "theme",
      "partStyles",
      "codeBlockIndent",
    ]);
    expect(getCatalogueComponent("Markdown")?.contract.parts).toEqual([
      "root",
      "heading",
      "link",
      "linkUrl",
      "code",
      "inlineCode",
      "codeBlock",
      "codeBlockBorder",
      "quote",
      "quoteBorder",
      "hr",
      "listBullet",
      "bold",
      "italic",
      "underline",
      "strike",
      "strikethrough",
      "paragraph",
      "list",
      "item",
      "marker",
    ]);
    expect(catalogueProps("Progress")).toEqual([
      "value",
      "min",
      "max",
      "indeterminate",
      "label",
      "description",
      "orientation",
      "columns",
      "width",
      "showValue",
      "frame",
      "animated",
      "reducedMotion",
      "noMotion",
      "noColor",
    ]);
    expect(catalogueProps("Gauge")).toEqual([
      "value",
      "min",
      "max",
      "range",
      "label",
      "description",
      "orientation",
      "columns",
      "width",
      "showValue",
      "tone",
      "thresholds",
      "threshold",
      "noColor",
      "reducedMotion",
      "noMotion",
    ]);
    expect(catalogueProps("RichTextBlocks")).toEqual([
      "blocks",
      "label",
      "selectable",
      "selection",
      "search",
      "columns",
      "gap",
      "wrap",
      "noColor",
      "partStyles",
    ]);
    expect(catalogueProps("Sparkline")).toEqual([
      "series",
      "values",
      "label",
      "alt",
      "description",
      "columns",
      "width",
      "min",
      "max",
      "mode",
      "emptyLabel",
      "showSummary",
      "profile",
      "partStyles",
    ]);
  });

  it("keeps emitted Markdown roles within its portable contract", () => {
    const result = renderNative(
      Markdown({
        source:
          "# heading\n\n[link](https://example.test)\n\n- item\n\n> quote\n\n---\n\n| Name | Value |\n| --- | --- |\n| one | ready |",
      }),
      {
        actionPolicy: "allow-unmanaged",
        sessionGeneration: 1n,
        viewport: { columns: 80, rows: 24 },
      },
    ).value;
    const roles = new Set(result.accessibility.nodes.map((node) => node.role));
    const contract = getCatalogueContract("Markdown");
    expect(contract).toBeDefined();
    for (const role of roles) expect(contract?.semantics).toContain(role);
    expect([...roles]).toEqual(
      expect.arrayContaining([
        "document",
        "region",
        "heading",
        "link",
        "list",
        "listitem",
        "separator",
        "grid",
        "row",
        "columnheader",
        "cell",
      ]),
    );
  });

  it("publishes the Slider contract", () => {
    expect(catalogueProps("Slider")).toEqual([
      "value",
      "defaultValue",
      "min",
      "max",
      "step",
      "label",
      "disabled",
      "loading",
      "error",
      "noColor",
      "columns",
      "width",
      "showValue",
      "commandId",
      "decreaseCommandId",
      "increaseCommandId",
      "minCommandId",
      "maxCommandId",
      "setCommandId",
      "trackCommandId",
      "dragCommandId",
      "partStyles",
    ]);
    expect(getCatalogueContract("Slider")).toMatchObject({
      parts: ["root", "track", "fill", "thumb", "value"],
      semantics: ["region"],
      events: ["activate", "focus", "blur", "change"],
    });
  });

  it("publishes the generic Grid contract separately from DataGrid", () => {
    expect(catalogueProps("Grid")).toEqual([
      "children",
      "label",
      "columns",
      "rows",
      "columnTracks",
      "rowTracks",
      "gap",
      "rowGap",
      "columnGap",
      "viewportColumns",
      "viewportRows",
      "items",
      "partStyles",
    ]);
    expect(getCatalogueContract("Grid")).toMatchObject({
      parts: ["root", "row", "cell", "item"],
      semantics: ["region"],
    });
    expect(getCatalogueComponent("Grid")?.examples[0]?.props).toMatchObject({ label: "grid" });
    expect(catalogueProps("Grid")).not.toContain("source");
  });

  it("publishes the caller-owned process and terminal surfaces", () => {
    expect(catalogueProps("ProcessView")).toEqual([
      "controller",
      "snapshot",
      "status",
      "state",
      "output",
      "outputChunks",
      "entries",
      "lines",
      "logController",
      "label",
      "outputLabel",
      "maxMaterialized",
      "offset",
      "followTail",
      "paused",
      "filter",
      "selection",
      "activeId",
      "focusedId",
      "selectedId",
      "selectedIds",
      "selectionAnchorId",
      "search",
      "query",
      "caseSensitive",
      "selectable",
      "noColor",
      "navigation",
      "showControls",
      "cancelCommandId",
      "restartCommandId",
      "cancelLabel",
      "restartLabel",
      "emptyLabel",
      "loadingLabel",
      "errorLabel",
      "message",
      "partStyles",
      "columns",
    ]);
    expect(catalogueProps("TerminalSurface")).toEqual([
      "frame",
      "surface",
      "scrollback",
      "controller",
      "state",
      "status",
      "error",
      "label",
      "loadingLabel",
      "exitedLabel",
      "errorLabel",
      "unsupportedLabel",
      "closedLabel",
      "disclosure",
      "columns",
      "rows",
      "offsetColumn",
      "offsetRow",
      "selection",
      "focused",
      "profile",
      "nativeAdmission",
      "forceCell",
      "focusCommandId",
      "copyCommandId",
      "captureCommandId",
      "scrollCommandId",
    ]);
    expect(getCatalogueComponent("ProcessView")?.examples[0]?.props).toMatchObject({
      status: "idle",
      columns: 80,
    });
    expect(getCatalogueComponent("TerminalSurface")?.examples[0]?.props).toMatchObject({
      state: "closed",
      columns: 80,
      rows: 24,
    });
    expect(getCatalogueContract("ProcessView")).toMatchObject({
      parts: [
        "root",
        "status",
        "controls",
        "control",
        "cancel",
        "restart",
        "output",
        "empty",
        "error",
      ],
      semantics: ["region", "status", "toolbar", "log", "listitem"],
      events: ["update", "activate", "focus", "blur"],
    });
    expect(getCatalogueContract("TerminalSurface")).toMatchObject({
      parts: ["root"],
      semantics: ["region", "row", "cell", "status"],
      events: ["focus", "blur", "input", "change", "scroll"],
    });
  });

  it("publishes responsive core inputs with usable defaults", () => {
    expect(catalogueProps("Tabs")).toContain("columns");
    expect(catalogueProps("Table")).toContain("viewportRows");
    expect(getCatalogueComponent("Tabs")?.examples[0]?.props).toMatchObject({ columns: 80 });
    expect(getCatalogueComponent("Table")?.examples[0]?.props).toMatchObject({
      viewportColumns: 80,
      viewportRows: 24,
    });
  });

  it("publishes stable parts, state attributes, events, semantics, and recipe precedence", () => {
    expect(CATALOGUE_RECIPE_PRECEDENCE).toEqual([
      "defaultRecipe",
      "className",
      "style",
      "partStyles",
    ]);
    for (const entry of CATALOGUE) {
      expect(entry.contract.parts).toContain("root");
      expect(entry.contract.states).toEqual(entry.states);
      expect(entry.contract.dataAttributes).toEqual(
        expect.arrayContaining(["data-part", "data-state"]),
      );
      expect(entry.contract.events).toEqual(expect.any(Array));
      expect(entry.contract.semantics.length).toBeGreaterThan(0);
      expect(entry.contract.recipePrecedence).toEqual(CATALOGUE_RECIPE_PRECEDENCE);
      expect(Object.isFrozen(entry.contract)).toBe(true);
      expect(Object.isFrozen(entry.contract.parts)).toBe(true);
      expect(Object.isFrozen(entry.contract.dataAttributes)).toBe(true);
      expect(Object.isFrozen(entry.contract.events)).toBe(true);
      expect(Object.isFrozen(entry.contract.semantics)).toBe(true);
      expect(Object.isFrozen(entry.contract.states)).toBe(true);
    }

    expect(getCatalogueContract("Button")).toMatchObject({
      parts: ["root", "content"],
      events: ["activate", "focus", "blur"],
      semantics: ["button"],
      defaultRecipe: "ui-button",
    });
    expect(getCatalogueContract("Tabs")).toMatchObject({
      parts: ["root", "tablist", "tab", "tabpanel"],
      semantics: ["region", "tablist", "tab", "tabpanel"],
    });
    expect(getCatalogueContract("CommandPalette")?.semantics).toEqual([
      "dialog",
      "listbox",
      "option",
      "status",
      "textbox",
      "list",
      "listitem",
      "region",
    ]);
    expect(getCatalogueContract("KeyHint")).toMatchObject({
      states: ["default", "empty", "truncated"],
      events: [],
      semantics: ["status"],
    });
    expect(getCatalogueContract("Chart")).toMatchObject({
      parts: [
        "root",
        "plot",
        "axes",
        "axis",
        "ticks",
        "tick",
        "line",
        "bar",
        "area",
        "series",
        "legend",
        "summary",
        "fallback",
        "target",
        "focus",
        "selection",
        "tooltip",
      ],
      semantics: ["chart", "listitem", "status"],
    });
    expect(getCatalogueComponent("ScrollBar")).toMatchObject({
      name: "ScrollBar",
      props: [
        "label",
        "model",
        "scrollbar",
        "controller",
        "contentSize",
        "viewportSize",
        "offset",
        "trackSize",
        "columns",
        "rows",
        "orientation",
        "visibility",
        "disabled",
        "scrollCommandId",
        "trackCommandId",
        "dragCommandId",
        "showCorner",
        "partStyles",
      ],
      states: ["default", "focused", "dragging", "disabled"],
    });
    expect(getCatalogueContract("ScrollBar")).toMatchObject({
      parts: ["root", "track", "thumb", "corner"],
      events: ["focus", "blur", "change", "scroll"],
      semantics: ["region", "separator"],
    });
    expect(getCatalogueContract("DocumentEditorView")).toBe(getCatalogueContract("DocumentEditor"));
  });

  it("publishes emitted roles and chart interaction style parts", () => {
    expect(getCatalogueContract("Table")?.semantics).toEqual(
      expect.arrayContaining([
        "grid",
        "region",
        "row",
        "columnheader",
        "cell",
        "separator",
        "status",
      ]),
    );
    expect(getCatalogueContract("DataGrid")?.semantics).toEqual(
      expect.arrayContaining([
        "grid",
        "region",
        "row",
        "columnheader",
        "cell",
        "separator",
        "status",
      ]),
    );
    expect(getCatalogueContract("Chart")?.parts).toEqual(
      expect.arrayContaining(["target", "focus", "selection", "tooltip"]),
    );
  });
});
