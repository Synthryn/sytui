# Frozen Tailwind probe matrix

`inventory.ts` preserves the 187 `className`/`category` rows and ordering from the
2026-11-08 audit's `tw-probe.json`, `results[]`. The source has no explicit row ID:
`id` is its zero-based array index; `className` is the human-readable identity.

The "Other families" category after them (T-58) adds the families the audit did not list:
`columns-*`, `float-*`, `object-*`, snap utilities, `select-none`, `list-*`, `decoration-*`,
`supports-*`, `sr-only`, `table-*`, `cursor-*`, `resize`, `appearance`, `placeholder:`,
`selection:`, `marker:`, `file:`, `inert`, `nth-*` and `landscape`. They are measured like every
other row, so a class the engine accepts without effect shows as `no effect` and a refused one as
`rejected`. `fidelity.ts` grades the twenty most used classes as `exact` or `approximate`.

Rows with an effect outside the cell grid are measured through structured output: `pointer-events-none`
presses an overlay on top of a pressable element and compares which of the two handled the press
(`recipes.ts`, `PressTarget`); `caret-*` compares the OSC 12 cursor colour the frame writes
(`harness.ts` and `kitty-terminal.mjs` add it to the evidence); `transition-discrete` samples a
border-style change over time like the other motion rows.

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
pnpm exec vitest run test/tailwind-probe-matrix.test.tsx test/tailwind-probe-kitty.test.tsx
```

`tailwind-probe-matrix.test.tsx` (cell route, `baseline.json`) and `tailwind-probe-kitty.test.tsx`
(Kitty route, `baseline-kitty.json`) are the regression locks: every row a baseline records as
`works` must keep passing. A baseline maps each probed row to its verdict (`works`, `partial`,
`no effect`, `rejected`, `deferred`). After a fix lands, record both with
`SYTUI_TEST_PROBE_UPDATE_BASELINE=1`, then regenerate `docs/tailwind-support.md` with
`tsx scripts/build/generate-tailwind-support.mjs`.

`tailwind-probe-gate.test.tsx` holds the C3 exit gate (C3 ratio >= 0.90). It is skipped until the
coordinator enables it at C3 exit with `SYTUI_TEST_PROBE_GATE=1` (remove the `skipIf` to make it
permanent).

The report is written to `.cache/tailwind-probe-matrix.json` (cell) or
`.cache/tailwind-probe-matrix-kitty.json` (repository root) even when a test fails: all row
results, official CSS and declaration/condition records, diagnostics, contrasting evidence and
per-family totals.

## The Kitty route

`kitty-terminal.mjs` spawns `kitty-child.ts` in a pseudo-terminal and answers its startup probes
like a Kitty terminal, so the application draws on the pixel route. Evidence is what that terminal
would show: the cell grid with its attributes and every placed image with a digest of its pixels.
The verification steps are the cell route's, with three differences:

- the cell-route no-ops and route-limited rows are probed; rows no terminal has stay out;
- transitions and animations run on wall time, so `kitty-motion.ts` polls the terminal until a
  condition holds (deadline polling, no fixed sleeps) and asserts only what wall time cannot
  falsify: a transition spans more frames than the instant change and ends on its frame, `delay-*`
  and `duration-*` are never shorter than they say, an animation keeps writing differing frames
  and writes nothing under reduced motion. Exact timing and easing are the cell route's frozen
  clock (`motion.ts`);
- a viewport variant is observed in a fresh session per size instead of a live resize, after which
  the application proves graphics again without an end the probe could wait for.
