import { describe, expect, it } from "vitest";
import * as library from "@synthryn/sytui";
import { ALL_COMPONENT_DOCS } from "../src/docs/docs-registry.ts";
import type { ComponentDoc } from "../src/docs/shared/doc.ts";

/** A part without a page of its own, shown by the samples of the page `on`. */
interface Shown {
  readonly on: string;
}
/** An export that draws nothing a page could show, and why. */
interface Unseen {
  readonly why: string;
}

const NO_PAGE: Readonly<Record<string, Shown | Unseen>> = {
  BarTrack: { on: "progress-bar" },
  CalendarCell: { on: "calendar" },
  CalendarGrid: { on: "calendar" },
  CalendarGridBody: { on: "calendar" },
  CalendarGridHeader: { on: "calendar" },
  CalendarHeaderCell: { on: "calendar" },
  CardContent: { on: "card" },
  CardDescription: { on: "card" },
  CardFooter: { on: "card" },
  CardHeader: { on: "card" },
  CardTitle: { on: "card" },
  ColumnResizer: { on: "table" },
  ColorSwatchPickerItem: { on: "color-swatch-picker" },
  ColorThumb: { on: "color-area" },
  ContextMenuTrigger: { on: "menu" },
  DialogDescription: { on: "dialog" },
  DialogFooter: { on: "dialog" },
  DialogHeader: { on: "dialog" },
  Header: { on: "list-box" },
  EmptyStateAction: { on: "empty-state" },
  EmptyStateDescription: { on: "empty-state" },
  EmptyStateIcon: { on: "empty-state" },
  EmptyStateTitle: { on: "empty-state" },
  NoticeDescription: { on: "notice" },
  NoticeTitle: { on: "notice" },
  ResizableHandle: { on: "resizable-panel-group" },
  ResizablePanel: { on: "resizable-panel-group" },
  SidebarContent: { on: "sidebar" },
  SidebarFooter: { on: "sidebar" },
  SidebarGroup: { on: "sidebar" },
  SidebarGroupLabel: { on: "sidebar" },
  SidebarHeader: { on: "sidebar" },
  SidebarInset: { on: "sidebar" },
  SidebarItem: { on: "sidebar" },
  SidebarProvider: { on: "sidebar" },
  SidebarSeparator: { on: "sidebar" },
  SidebarTrigger: { on: "sidebar" },
  ListLayout: { on: "list-box" },
  OverlayArrow: { on: "popover" },
  SliderOutput: { on: "color-slider" },
  SliderThumb: { on: "slider" },
  SliderTrack: { on: "slider" },
  TableLayout: { on: "table" },
  ToastContent: { on: "toast" },
  ToastQueue: { on: "toast" },
  Virtualizer: { on: "list-box" },
  Collection: { why: "Nests a list of items inside a TreeItem or a section; it draws nothing." },
  ErrorBoundary: { why: "Draws its children; its fallback appears only when rendering throws." },
  FocusScope: { why: "Keeps or restores focus around its children; it draws nothing." },
  MarkdownStream: { why: "Splits streamed Markdown into blocks for the Markdown component." },
  Provider: { why: "Hands context values to the parts below it; it draws nothing." },
  Scrollback: {
    why: "Writes above the footer of an inline app; the showcase takes the whole screen.",
  },
  SytuiAppError: { why: "The error an app fails with, not a component." },
  TerminalSurfaceController: { why: "Drives a TerminalSurface from a child process." },
  ThemeProvider: { why: "Sets the theme tokens; the showcase's theme menu is its use." },
  VirtualRows: { why: "The windowing that Virtualizer and the collections are built from." },
};

/** Component-like exports: PascalCase functions, classes and element types, contexts aside. */
const exported = Object.entries(library)
  .filter(([name]) => /^[A-Z][a-z]/u.test(name) && !name.endsWith("Context"))
  .filter(([, value]) => typeof value === "function" || typeof value === "object")
  .map(([name]) => name);

const pages: readonly ComponentDoc[] = ALL_COMPONENT_DOCS.flatMap((page) => [
  page,
  ...(page.parts ?? []),
]);

/** Every sample of a page, those of the parts shown on it included. */
const samplesOf = (slug: string): string => {
  const page = ALL_COMPONENT_DOCS.find((entry) => entry.slug === slug);
  return [page, ...(page?.parts ?? [])]
    .flatMap((doc) => [doc?.source, ...(doc?.variants ?? []).map((one) => one.source)])
    .join("\n");
};

describe("exports", () => {
  it("each have a page, a page that shows them, or a reason", () => {
    const documented = new Set(pages.map((page) => page.name));
    expect(exported.filter((name) => !documented.has(name) && !(name in NO_PAGE))).toEqual([]);
  });

  it("listed as having no page are still exported and still have none", () => {
    const documented = new Set(pages.map((page) => page.name));
    expect(
      Object.keys(NO_PAGE).filter((name) => !exported.includes(name) || documented.has(name)),
    ).toEqual([]);
  });

  it.each(
    Object.entries(NO_PAGE).flatMap(([name, entry]) => ("on" in entry ? [[name, entry.on]] : [])),
  )("%s is in a sample of the %s page", (name, slug) => {
    expect(samplesOf(slug ?? "")).toMatch(new RegExp(`\\b${name ?? ""}\\b`, "u"));
  });
});

describe("samples", () => {
  it("import from node:fs only what one of them calls", () => {
    const imports = pages.flatMap((page) =>
      [page.source, ...(page.variants ?? []).map((one) => one.source ?? "")].flatMap(
        (source) => source.match(/^import \{.*\} from "node:fs";$/gmu) ?? [],
      ),
    );
    expect(new Set(imports)).toEqual(new Set(['import { readFileSync } from "node:fs";']));
  });
});
