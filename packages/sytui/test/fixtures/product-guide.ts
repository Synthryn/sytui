import {
  createAccessibilitySnapshot,
  openAccessibilityView,
  type AccessibilitySourceNode,
} from "@sytui/core";
import { DocumentEditorController, DocumentSource } from "@sytui/controllers";
import {
  createDiagnosticsInspector,
  createRenderDiagnostic,
  renderComponent,
  serializeRenderDiagnostic,
} from "@sytui/testing";
import { createInputRef, runApp, staticSource, type SytuiRunReceipt, type UIElement } from "sytui";
import {
  createDataGridSource,
  DataGrid,
  Form,
  FormField,
  Image,
  Input,
  Markdown,
  MarkdownController,
  createMediaCapabilityHandoff,
  createMediaSource,
  DocumentEditor,
  LoadingState,
  AppShell,
  Button,
  Panel,
  Stack,
  StatusBar,
  Text,
  type DataGridQueryRequest,
  type DataGridQueryResult,
  TextInputController,
} from "sytui/ui";

export function controlledFormRecipe(): { readonly view: UIElement; readonly dispose: () => void } {
  const controller = new TextInputController({ maxLength: 80 });
  const inputRef = createInputRef(controller);
  const form = Form({
    label: "search",
    submitCommandId: "search.submit",
    submitLabel: "search",
    children: FormField({
      label: "query",
      children: inputRef.attach(Input({ controller, label: "query" })),
    }),
  });
  return {
    view: form,
    dispose: (): void => {
      controller.dispose();
    },
  };
}

export function runControlledFormRecipe(): Promise<SytuiRunReceipt> {
  const form = controlledFormRecipe();
  return runApp({
    source: staticSource(form.view),
    actions: { "search.submit": (): void => undefined },
  }).finally(() => {
    form.dispose();
  });
}

export function responsiveRecipe(status: "loading" | "ready"): UIElement {
  return AppShell({
    columns: 20,
    label: "build dashboard",
    statusBar: StatusBar({ items: [{ id: "status", label: "Status", value: status }] }),
    children: Stack({
      direction: "column",
      children: Panel({
        label: "builds",
        children: [
          status === "loading" ? LoadingState({ label: "Builds" }) : Text({ text: status }),
          Button({ label: "Retry", commandId: "build.retry", children: "Retry" }),
        ],
      }),
    }),
  });
}

export function dataGridRecipe(): UIElement {
  const source = createDataGridSource({
    count: 100_000,
    query(request: DataGridQueryRequest): DataGridQueryResult {
      return { totalCount: 100_000, start: request.offset, rows: [] };
    },
  });
  const grid = DataGrid({
    label: "jobs",
    columns: [
      { id: "name", label: "Name", sortable: true },
      { id: "state", label: "State" },
    ],
    source,
    viewportColumns: 80,
    maxMaterializedRows: 32,
    filterQuery: "running",
    sortColumnId: "name",
    sortDirection: "ascending",
  });
  source.dispose();
  return grid;
}

export function documentRecipe(): UIElement {
  const source = DocumentSource.fromString("first line\nsecond line");
  const controller = new DocumentEditorController(source);
  const view = DocumentEditor({
    controller,
    label: "notes",
    viewport: { topLine: 0, leftColumn: 0, width: 80, height: 12 },
    undoCommandId: "notes.undo",
    redoCommandId: "notes.redo",
    saveCommandId: "notes.save",
    cancelCommandId: "notes.cancel",
  });
  controller.dispose();
  return view;
}

export function markdownRecipe(): UIElement {
  const controller = new MarkdownController();
  controller.append("# Results\n\n");
  controller.append("The result is arriving in chunks.");
  return Markdown({ controller, label: "results", streaming: true });
}

export function mediaRecipe(): UIElement {
  const source = createMediaSource({ mimeType: "image/png", data: "iVBORw0KGgo=" });
  const handoff = createMediaCapabilityHandoff({
    capabilities: { images: true },
    acquire: () => ({ id: "preview-1", release: (): void => undefined }),
  });
  const lease = handoff.acquire(source, { columns: 20, rows: 8 }, "1");
  const view = Image({
    source,
    alt: "build preview",
    bounds: { columns: 20, rows: 8 },
    capabilities: handoff.capabilities,
    generation: "1",
    ...(lease === null ? {} : { lease }),
  });
  lease?.release();
  handoff.dispose();
  return view;
}

export function diagnosticRecipe(): void {
  const renderer = renderComponent(() => Text({ text: "ready" }), {
    viewport: { columns: 80, rows: 24 },
  });
  const diagnostic = createRenderDiagnostic(renderer.output);
  const serialized = serializeRenderDiagnostic(renderer.output);
  const inspector = createDiagnosticsInspector(renderer.output, { maxEntries: 128 });
  if (inspector.ok) {
    inspector.value.captureText();
    inspector.value.captureAnsi();
    inspector.value.capturePng();
  }
  void [diagnostic, serialized];
  renderer.dispose();
}

export function accessibilityRecipe(): void {
  const node: AccessibilitySourceNode = {
    id: 1n,
    parentId: null,
    role: "status",
    name: "build status",
    state: { checked: null, disabled: false, expanded: null, selected: false },
    text: "ready",
  };
  const snapshot = createAccessibilitySnapshot({
    sessionGeneration: 1n,
    revision: 1n,
    focusedNodeId: 1n,
    nodes: [node],
  });
  const view = snapshot.ok ? openAccessibilityView(snapshot.value, { maxLines: 32 }) : snapshot;
  void view;
}
