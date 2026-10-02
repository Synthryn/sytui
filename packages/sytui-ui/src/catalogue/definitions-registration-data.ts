import { DocumentEditor } from "../document-editor-view.ts";
import { component } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import { collectionStates, interactiveStates, virtualSource } from "./definitions-model.ts";
import { documentEditorExample, virtualizedListImplementation } from "./definitions-lookup.ts";

export function dataDefinitions(): readonly CatalogueDefinition[] {
  return [
    component(
      virtualizedListImplementation,
      "VirtualizedList",
      "data",
      [
        "source",
        "viewport",
        "renderItem",
        "selection",
        "selectionController",
        "activeId",
        "focusedId",
        "selectedIds",
        "selectionAnchorId",
        "partStyles",
      ],
      collectionStates,
      {
        source: virtualSource,
        viewport: { columns: 80, rows: 8 },
        renderItem: (value: string): string => value,
      },
      {
        source: "virtual source",
        viewport: { columns: 80, rows: 8 },
        renderItem: "(value: string) => value",
      },
      [],
      undefined,
      undefined,
      `const source = { count: 1, getKey: () => "one", getItem: () => "one" };\n\n<VirtualizedList source={source} viewport={{ columns: 80, rows: 8 }} renderItem={(value: string) => value} />`,
    ),
    component(
      DocumentEditor,
      "DocumentEditor",
      "data",
      ["controller", "viewport", "selection"],
      interactiveStates,
      {},
      { controller: "DocumentEditorController" },
      ["DocumentEditorView"],
      documentEditorExample,
      undefined,
      `import { DocumentEditorController } from "sytui/ui";\n\nconst controller = new DocumentEditorController("Example document");\n\n<DocumentEditor controller={controller} />`,
    ),
  ];
}
