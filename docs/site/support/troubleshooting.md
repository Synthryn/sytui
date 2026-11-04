# Troubleshooting

Start with the first actionable error code or lifecycle outcome. SyTUI fails
closed when runtime, artifact, route, or capability evidence is incomplete;
do not infer support from a terminal brand or a successful import alone.

## Package and native runtime failures

| Error                                    | Check                                                                | Remedy                                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `SYTUI_NATIVE_ARTIFACT_INVALID`          | The selected artifact metadata or native result is malformed.        | Rebuild or install the complete native package and run it again.                                     |
| `SYTUI_NATIVE_API_UNSUPPORTED`           | Node or Bun is outside the declared native API range.                | Install a supported Node or Bun version, rebuild, and rerun the packed smoke.                        |
| `SYTUI_NATIVE_PLATFORM_UNSUPPORTED`      | No artifact is declared for the OS, architecture, or Linux libc.     | Use a declared artifact cell or build and package that cell through the native artifact workflow.    |
| `SYTUI_NATIVE_ARTIFACT_MISSING`          | The package does not contain its native binary.                      | Build and pack the complete host closure; do not use a workspace link or partial archive.            |
| `SYTUI_NATIVE_LOAD_FAILED`               | The binary, Node-API contract, or platform loader could not load it. | Verify runtime, platform cell, checksum, and provenance, then rebuild or install a complete archive. |
| `SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED` | The binary does not match its authenticated checksum.                | Discard the incomplete archive and create a fresh packed artifact.                                   |

Use the declared validation cells: Node `22.22.1` (minimum), Node `22.23.2`, or Bun `1.3.14`. Run the
smallest reproducible package proof from the repository checkout:

```sh
npm run build
npm --prefix packages/sytui run pack:check
npm --prefix packages/sytui-host-node run runtime:smoke:node
```

Run the Bun smoke only with Bun `1.3.14` (or another declared `1.3.x` runtime):

```sh
npm --prefix packages/sytui-host-node run runtime:smoke:bun
```

These checks use clean packed artifacts. A workspace link or repository
`dist` directory is not a packed-consumer proof.

## Style utilities, CSS, and compatibility diagnostics

Keep the diagnostic `code`, offending token or property, source span, and
`remedy` together when a style compile fails. SyTUI fails closed: an unknown
utility, invalid CSS, unsupported variant, or unsupported property emits a
diagnostic; it is never silently ignored. Use the [generated compatibility
reference](../reference/tailwind-compatibility.md) for the exact class,
property, or variant row. Its [utility namespace](../reference/tailwind-compatibility.md#utility-namespace-index),
[variant](../reference/tailwind-compatibility.md#variant-index), and [CSS
property](../reference/tailwind-compatibility.md#css-property-index) indexes
are the source of truth. For the exact code/remedy pair, use the [migration
guide's diagnostics table](../guides/tailwind-css-migration.md#diagnostics-stop-guessing)
instead of copying its classification rules here.

Decision path:

1. For `SYTUI_STYLE_UNKNOWN_UTILITY`, search the utility namespace and concrete
   class indexes before changing the token.
2. For invalid CSS (`SYTUI_STYLE_INVALID_VALUE`,
   `SYTUI_STYLE_INVALID_VARIABLE`, `SYTUI_STYLE_UNSUPPORTED_SYNTAX`, or
   `SYTUI_STYLE_LIMIT_EXCEEDED`), use the migration diagnostics table for the
   emitted code and preserve its remedy.
3. For unsupported variants or routes (`SYTUI_STYLE_INVALID_VARIANT`,
   `SYTUI_STYLE_UNSUPPORTED_CAPABILITY`, or
   `SYTUI_STYLE_UNSUPPORTED_PROPERTY`), inspect the generated variant/property
   row and keep the documented fallback or diagnostic visible.
4. Treat `SYTUI_STYLE_MAPPING_CELL_FALLBACK` as explicit output, not a silent
   no-op; retain the code and remedy in developer tooling.

## Incomplete custom themes

If `createReactApp(...).start()` or `runReactApp(...)` reports
`SYTUI_APP_RENDER_FAILURE` with missing semantic token names, start from a
built-in UI theme preset and override its token values. Keep every required
role. This diagnostic lists only the fixed role names, never custom values or
paths; unrelated render failures retain the generic redacted message.

## Blank, garbled, or unexpectedly plain output

1. Confirm that the process has the route you intended: direct POSIX TTY,
   ConPTY, pipe, multiplexer, SSH, or another non-transparent route.
2. Confirm `$TERM` and stream flags. `TERM=dumb`, redirected output, and
   unknown or malformed evidence intentionally select the plain profile.
   See [style environment and no-color negotiation](../concepts/terminal-model.md#style-environment-and-no-color-negotiation)
   for `NO_COLOR`, `COLORTERM`, and `app.styleEnvironment` behavior.
3. Test the actual `tmux`, `zellij`, `screen`, SSH, proxy, or emulator route
   before enabling optional mouse, bracketed paste, hyperlink, graphics, or
   keyboard controls.
4. Keep labels, state, focus, and values visible in the cell-first view. Plain
   output is a supported fallback, but it is not an interactive PTY promise.

ConPTY is ANSI and cell-only. Unsupported APC/image output is consumed by the
bounded fallback path; ConPTY alone does not enable Kitty graphics. SyTUI does
not promise emulator-specific graphics, `modifyOtherKeys`, or every OSC
feature without physical evidence. Kitty keyboard extensions are similarly
route-scoped: a failed or unknown capability probe leaves classic input in
place.

## Keys, focus, or pointer actions do not work

- Define commands once in the application keymap. Keyboard dispatch, the
  visible legend, and command-palette rows must use the same command registry.
- A multi-stroke route waits only for its bounded `timeoutMs`. Render
  `app.interaction.snapshot.keySequence.pendingDisplay` as the progress hint
  and dispatch Escape to cancel safely.
- A pointer action must target a focused, enabled semantic node. Disabled
  controls retain their semantic identity but do not dispatch.
- Keep keyboard and pointer routes on the same semantic command; do not add a
  terminal escape sequence or a second component-local action path.

## The terminal is not restored

Use one lifecycle owner and close it from `finally`:

```tsx
import { createReactApp } from "sytui";
import { Text } from "@sytui/react";

const app = createReactApp({ element: <Text text="ready" /> });
try {
  await app.run();
} finally {
  await app.close();
}
```

`createReactApp` leaves process-signal ownership to the caller. `runReactApp`
instead installs the default interrupt policy unless you set
`advanced.interrupts: { signalPolicy: "caller" }`.
`close()` and `dispose()` are idempotent; teardown restores owned modes in
reverse order. If both the main run and cleanup fail, inspect the
`AggregateError` rather than discarding either failure.

## Rich content is missing

`Image` requires all of the following: a host image capability, a
matching active lease, an explicit cell `bounds`, a validated base64 source,
and an accessible `alt`. Missing capability, stale generation, mismatched
lease, unsupported metadata, cancellation, and oversized payloads fall back to
sanitized `alt` text. Dispose the capability handoff after its session
releases leases.

Do not make application code decode bytes or emit Kitty/APC bytes. Rich output
is host-admitted and optional; cell text is the portable fallback.

## Accessibility or narrow-layout regressions

Check the semantic snapshot rather than terminal pixels alone. Every
interactive surface needs a stable name and keyboard route. Preserve role,
name, value, disabled, selected, expanded, focus, and live-region state in
the 20-column and no-Unicode forms. This metadata is not evidence of
UIAutomation, AT-SPI, AccessKit, or screen-reader parity; a cooperating host
must provide a separate bridge and physical evidence.

When a screen is crowded, prefer semantic responsive catalogue components and
bounded content. Do not solve a cell-width issue by adding browser CSS or a
second renderer.

## Deterministic evidence

Use `@sytui/testing` for component, frame, interaction, accessibility, and
diagnostic assertions. Then add a real PTY check when terminal ownership,
physical input, output encoding, or restoration is the risk. A diagnostic hash
or successful headless render does not prove that a particular terminal
emulator rendered the same pixels.
