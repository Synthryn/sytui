import { DocumentEditorController, Text, TextInputController } from "../src/index.ts";

/**
 * Live props for the components whose catalogue example props are descriptive
 * strings (controllers, sources, callbacks) rather than renderable values.
 */
export const LIVE_PROPS: Readonly<Record<string, Readonly<Record<string, unknown>>>> =
  Object.freeze({
    Input: { id: "q", value: "draft" },
    Dialog: {
      open: true,
      title: "Title",
      description: "Description",
      children: Text({ text: "body" }),
      closeLabel: "close",
    },
    Composer: {
      controller: new TextInputController({ value: "hi" }),
      label: "message",
      submitCommandId: "message.send",
    },
    DocumentEditor: { controller: new DocumentEditorController("document") },
    Tabs: {
      items: [
        { id: "a", label: "A", panel: Text({ text: "pa" }) },
        { id: "b", label: "B" },
      ],
      activeId: "a",
    },
    ConfirmDialog: { open: true },
    Menu: { items: [{ id: "a", label: "alpha" }], selectedId: "a" },
    RadioGroup: { items: [{ id: "a", label: "alpha" }], selectedId: "a", label: "choices" },
    Drawer: { open: true, children: Text({ text: "body" }) },
    Sheet: { open: true, children: Text({ text: "body" }) },
    Popover: { open: true, children: Text({ text: "body" }) },
    Toast: { message: "saved", open: true },
    ToastStack: { items: [{ id: "a", message: "saved" }] },
    StatusBar: { items: [{ id: "a", label: "mode", value: "ok" }] },
    Tree: { items: [{ id: "a", label: "src", children: [{ id: "b", label: "main" }] }] },
    Table: {
      columns: [{ id: "n", label: "Name" }],
      rows: [{ id: "r", cells: { n: "alpha" } }],
    },
    Select: { label: "pick", open: true, items: [{ id: "a", label: "alpha" }], clearable: true },
    Combobox: { open: true, items: [{ id: "a", label: "alpha" }], query: "a" },
    CommandPalette: { open: true, items: [{ id: "a", label: "Run" }], query: "" },
    Markdown: { source: "# Title\n\n> quote\n\n- item\n\n`code` and **bold**\n\n```\nx\n```\n---" },
    VirtualizedList: {
      source: { count: 1, getKey: () => "one", getItem: () => "one" },
      viewport: { columns: 20, rows: 4 },
      renderItem: (value: string) => Text({ text: value }),
    },
  });
