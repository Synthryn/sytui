// The twenty most used classes with how faithfully each route draws them. The probe only detects
// a change; this says whether the change is what CSS means (`exact`) or a stand-in (`approximate`:
// a line glyph for a border, a whole-cell length). `tailwind-fidelity.test.tsx` asserts the cell
// route's structured output for every row; the generator turns an `approximate` row that the probe
// measured as `works` into the `approximate` status of docs/tailwind-support.md.
export type Fidelity = "exact" | "approximate";

export interface FidelityRow {
  readonly className: string;
  readonly cell: Fidelity;
  readonly kitty: Fidelity;
  /** Why a route is approximate, with the limitation id the page explains it under. */
  readonly note: string;
}

const QUANTIZED = "Whole cells: SYTUI_LIMIT_CELL_QUANTIZATION.";
const CELL_LINE = "A square border is a one-cell line glyph on both routes, not a pixel width.";

export const fidelity: readonly FidelityRow[] = [
  { className: "flex", cell: "exact", kitty: "exact", note: "" },
  { className: "items-center", cell: "exact", kitty: "exact", note: "" },
  { className: "justify-between", cell: "exact", kitty: "exact", note: "" },
  { className: "w-full", cell: "exact", kitty: "exact", note: "" },
  { className: "p-4", cell: "approximate", kitty: "approximate", note: QUANTIZED },
  { className: "gap-2", cell: "approximate", kitty: "approximate", note: QUANTIZED },
  { className: "text-center", cell: "exact", kitty: "exact", note: "" },
  { className: "font-bold", cell: "exact", kitty: "exact", note: "" },
  { className: "italic", cell: "exact", kitty: "exact", note: "" },
  { className: "underline", cell: "exact", kitty: "exact", note: "" },
  { className: "uppercase", cell: "exact", kitty: "exact", note: "" },
  { className: "truncate", cell: "exact", kitty: "exact", note: "" },
  { className: "bg-blue-600", cell: "exact", kitty: "exact", note: "" },
  { className: "border", cell: "approximate", kitty: "approximate", note: CELL_LINE },
  { className: "border-2", cell: "approximate", kitty: "approximate", note: CELL_LINE },
  {
    className: "rounded",
    cell: "approximate",
    kitty: "exact",
    note: "The cell route draws a rounded corner glyph on a bordered box only.",
  },
  {
    className: "rounded-full",
    cell: "approximate",
    kitty: "exact",
    note: "The cell route draws the same corner glyph as `rounded`.",
  },
  {
    className: "shadow-lg",
    cell: "approximate",
    kitty: "exact",
    note: "The cell route shifts the box by whole cells at no less than 25% alpha.",
  },
  { className: "opacity-50", cell: "exact", kitty: "exact", note: "" },
  {
    className: "ring-2",
    cell: "approximate",
    kitty: "exact",
    note: "The cell route draws a one-cell ring.",
  },
];
