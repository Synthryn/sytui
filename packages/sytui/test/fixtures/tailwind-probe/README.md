# Frozen Tailwind probe matrix

`inventory.ts` preserves the 187 `className`/`category` rows and ordering from the
2026-11-08 audit's `tw-probe.json`, `results[]`. The source has no explicit row ID:
`id` is its zero-based array index; `className` is the human-readable identity.

## Exclusions (frozen before any measurement, rationale in `inventory.ts`)

- `print:hidden`: browser-only (no print-document rendering context in a terminal).
- D-30 cell no-ops, accepted without effect so no cell can show them: `text-sm`, `text-xl`,
  `text-[length:var(--size)]`, `**:text-sm` (font-size), `font-mono` (font-family),
  `tracking-wide` (letter-spacing), `leading-tight` (line-height).

By D-29 the C3 gate also leaves out the three C8 families (Transforms, Transitions,
Animations); their rows stay in the full matrix and are reported there, never relabelled
browser-only.

## How a row is verified

A row passes only if it is recognised by the official compiler, lowered without condition or
declaration diagnostics, admitted by the native session (no `sytui.style.unsupported` log line
from the candidate's sessions), and render-verified against a contrasting control on the real
admitted frame, compared over the **full frame width** (cell style partition + glyph spans, and
SGR bytes for paint rows). `recipes.ts` gives every row a scene that can observe it:

- plain rows: candidate versus a control class that differs from the candidate's effect;
- conditional rows: the inactive state must equal the control, the active state must differ from
  it, and (where a live switch is possible) flipping on and off again restores the inactive frame.
  The condition is switched by pointer/keyboard actions (hover, focus, press), structure
  (preceding sibling for `first:`/`odd:`, checked child for `has-[:checked]`, focused parent for
  `in-focus:`, group/peer markers, container width), `styleEnvironment` (`colorScheme`,
  `reducedMotion`, `noColor` for `forced-colors:`/`contrast-more:`) or viewport size
  (`sm:`..`lg:`, `portrait:`);
- `pointer-coarse:` can only be checked in its active state: the test terminal's mouse capture
  is negotiated and `mouse: false` is rejected.

The fixture root has a fixed 640x384 px size (8x16 px per cell): a percentage width needs a
definite container.

## Running

From `packages/sytui`:

```sh
npx vitest run test/tailwind-probe-matrix.test.tsx
```

`tailwind-probe-matrix.test.tsx` is the regression lock: every row in `baseline.json` must keep
passing. After a fix lands, record the new baseline with `SYTUI_PROBE_UPDATE_BASELINE=1`.

`tailwind-probe-gate.test.tsx` holds the C3 exit gate (C3 ratio >= 0.90). It is skipped until the
coordinator enables it at C3 exit with `SYTUI_PROBE_GATE=1` (remove the `skipIf` to make it
permanent).

The report is written to `.cache/tailwind-probe-matrix.json` (repository root) even when a test
fails: all row results, official CSS and declaration/condition records, diagnostics, contrasting
native cell evidence and per-family totals.
