import {
  createAccessibilitySnapshot,
  openAccessibilityView,
  type AccessibilitySourceNode,
} from "@sytui/core";
import { createElement as h, type ReactElement } from "react";
import {
  Button,
  Cell,
  Column,
  Form,
  Input,
  Label,
  ProgressBar,
  Row,
  Table,
  TableBody,
  TableHeader,
  TextArea,
  TextField,
  run,
  type SytuiRunReceipt,
} from "sytui";
import { render } from "sytui/testing";
import { Image, createMediaSource } from "sytui/ui";

export function controlledFormRecipe(): ReactElement {
  return h(
    Form,
    { "aria-label": "search", onSubmit: (): void => undefined },
    h(TextField, { name: "query" }, h(Label, null, "query"), h(Input)),
    h(Button, { type: "submit" }, "search"),
  );
}

export function runControlledFormRecipe(): Promise<SytuiRunReceipt> {
  return run(controlledFormRecipe()).waitUntilExit();
}

export function responsiveRecipe(status: "loading" | "ready"): ReactElement {
  return h(
    "view",
    { "aria-label": "build dashboard", className: "flex-col gap-1" },
    h(
      "view",
      { "aria-label": "builds", className: "flex-col" },
      status === "loading"
        ? h(ProgressBar, { "aria-label": "Builds", isIndeterminate: true })
        : h("text", null, status),
      h(Button, { onPress: (): void => undefined }, "Retry"),
    ),
    h("text", { role: "status" }, `Status: ${status}`),
  );
}

export function dataGridRecipe(): ReactElement {
  const jobs = [
    { id: "build", name: "build", state: "running" },
    { id: "test", name: "test", state: "running" },
  ];
  return h(
    Table,
    {
      "aria-label": "jobs",
      sortDescriptor: { column: "name", direction: "ascending" },
      onSortChange: (): void => undefined,
    },
    h(
      TableHeader,
      null,
      h(Column, { id: "name", isRowHeader: true, allowsSorting: true }, "Name"),
      h(Column, { id: "state" }, "State"),
    ),
    h(
      TableBody,
      null,
      ...jobs.map((job) =>
        h(Row, { key: job.id, id: job.id }, h(Cell, null, job.name), h(Cell, null, job.state)),
      ),
    ),
  );
}

export function documentRecipe(): ReactElement {
  return h(
    TextField,
    { "aria-label": "notes", defaultValue: "first line\nsecond line" },
    h(TextArea),
  );
}

export function markdownRecipe(): ReactElement {
  return h(
    "view",
    { "aria-label": "results", className: "flex-col" },
    h("text", { className: "font-bold" }, "Results"),
    h("text", null, "The result is arriving in chunks."),
  );
}

export function mediaRecipe(): ReturnType<typeof Image> {
  const source = createMediaSource({ mimeType: "image/png", data: "iVBORw0KGgo=" });
  return Image({ source, alt: "build preview", bounds: { columns: 20, rows: 8 } });
}

export async function diagnosticRecipe(): Promise<void> {
  const view = await render(h("text", null, "ready"), { columns: 80, rows: 24 });
  try {
    void [view.frame(), view.screen.getByText("ready")];
  } finally {
    await view.unmount();
  }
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
