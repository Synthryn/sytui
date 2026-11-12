import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { TerminalSurface } from "./terminal-surface.ts";

// #region demo
const DIGEST = "0".repeat(64);
const frame = {
  spec: { contractId: "CellFrame", revision: "0.6" },
  frameId: "1",
  sceneRevision: "1",
  columns: 8,
  rows: 1,
  unicodeProfileHash: DIGEST,
  themeProfileHash: DIGEST,
  cursor: null,
  styles: [{ id: "1", foreground: "default", background: "default", attributes: [] }],
  links: [],
  spans: [
    {
      id: "1",
      row: 0,
      startColumn: 0,
      width: 1,
      text: "$",
      styleId: "1",
      linkId: null,
      semanticOwner: "1",
      hitOwner: null,
      sourceStart: null,
      sourceEnd: null,
    },
  ],
  cells: [
    { kind: "head", spanId: "1" },
    ...Array.from({ length: 7 }, () => ({ kind: "empty", styleId: "1", linkId: null }) as const),
  ],
  frameHash: DIGEST,
} as const;

const Demo = () => createElement(TerminalSurface, { frame, label: "build shell", rows: 2 });
// #endregion

export default {
  name: "TerminalSurface",
  slug: "terminal-surface",
  group: "Media",
  description:
    "Shows a child terminal's cell frame, with its colors and attributes, as rows of text in a native custom surface.",
  Demo,
  variants: [
    {
      title: "Loading",
      Demo: () => createElement(TerminalSurface, { label: "build shell", columns: 20, rows: 2 }),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "frame", type: "CellFrame | null", description: "The child's current frame." },
    {
      name: "surface",
      type: "CellSurface",
      description: "An admitted cell surface; its frame is read on every render.",
    },
    {
      name: "controller",
      type: "TerminalSurfaceControllerLike",
      description: "Supplies frame, scrollback, state and viewport from its snapshot.",
    },
    {
      name: "scrollback",
      type: "readonly string[]",
      description: "Plain-text rows above the frame.",
    },
    {
      name: "state",
      type: "TerminalSurfaceState",
      default: '"running" | "loading"',
      description: "Lifecycle of the child; only running and exited show the frame.",
    },
    { name: "error", type: "string", description: "Shown when the state is failed." },
    { name: "label", type: "string", default: '"terminal"', description: "Accessible name." },
    {
      name: "loadingLabel",
      type: "string",
      default: '"loading terminal..."',
      description: "Shown while loading.",
    },
    {
      name: "exitedLabel",
      type: "string",
      default: '"terminal exited"',
      description: "Shown when the child exited without a frame.",
    },
    {
      name: "errorLabel",
      type: "string",
      default: '"terminal unavailable"',
      description: "Shown when failed without an `error`.",
    },
    {
      name: "unsupportedLabel",
      type: "string",
      default: '"terminal unsupported"',
      description: "Shown when unsupported.",
    },
    {
      name: "closedLabel",
      type: "string",
      default: '"terminal closed"',
      description: "Shown when closed.",
    },
    {
      name: "columns",
      type: "number",
      description: "Width in cells; default the frame's columns.",
    },
    { name: "rows", type: "number", description: "Height in cells; default the frame's rows." },
    {
      name: "offsetRow",
      type: "number",
      default: "0",
      description: "The first row of scrollback plus frame the box shows.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-col overflow-hidden"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations; the box size always wins.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The surface's host element." },
  ],
  renderProps: [
    { name: "isDisabled", type: "boolean", description: "No frame is shown." },
    {
      name: "state",
      type: "TerminalSurfaceState",
      description: "Lifecycle of the child terminal.",
    },
  ],
  dataAttributes: [
    { name: "data-state", description: "The lifecycle state." },
    { name: "data-disabled", description: "Present while no frame is shown." },
  ],
  keys: [],
  a11y: {
    role: "region",
    name: "label",
    states: ["disabled while no frame is shown"],
    notes: ["The value reports state, size and scrollback rows."],
  },
  source: `const DIGEST = "0".repeat(64);
const frame = {
  spec: { contractId: "CellFrame", revision: "0.6" },
  frameId: "1",
  sceneRevision: "1",
  columns: 8,
  rows: 1,
  unicodeProfileHash: DIGEST,
  themeProfileHash: DIGEST,
  cursor: null,
  styles: [{ id: "1", foreground: "default", background: "default", attributes: [] }],
  links: [],
  spans: [
    {
      id: "1",
      row: 0,
      startColumn: 0,
      width: 1,
      text: "$",
      styleId: "1",
      linkId: null,
      semanticOwner: "1",
      hitOwner: null,
      sourceStart: null,
      sourceEnd: null,
    },
  ],
  cells: [
    { kind: "head", spanId: "1" },
    ...Array.from({ length: 7 }, () => ({ kind: "empty", styleId: "1", linkId: null }) as const),
  ],
  frameHash: DIGEST,
} as const;

const Demo = () => createElement(TerminalSurface, { frame, label: "build shell", rows: 2 });`,
} satisfies ComponentDoc;
