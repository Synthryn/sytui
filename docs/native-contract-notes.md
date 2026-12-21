# Native contract notes

Contract details of the style, protocol and session layers that code changes must preserve.

Rust declaration consumers use `StyleValueCompiler::compile_property_value`
with a canonical property ID and caller-owned `ByteSpan`. It shares utility
value/schema admission without fabricating a class token, enforces source-byte
and function-depth bounds, and preserves existing slots on rejection. This is
a value compiler, not a stylesheet parser or selector matcher.

`StyleCascadePriority` retains importance, named CSS layer order and selector
specificity in the shared scalar/typed cascade. The eight application source
layers remain distinct from named CSS layers. Adapters must preserve priority
when converting declarations; the winning value exposes it separately from the
existing compact layer/order provenance. Default priority keeps existing
last-wins behavior, and the cascade does not perform selector matching.

Native catalog 0.15 retains the appended `scrollbar-width`, `text-intensity` and
`text-inverse` properties and activates typed `background-gradient` and
`box-shadow` without renumbering existing properties. Emphasis is an attribute set emitted in
`bold dim inverse italic underline` order; TypeScript array order is intentionally
not preserved. Registry 0.5 uses typed ANSI16/ANSI256 semantic-color records,
not text values. Retained class colors preserve palette identity; the unchanged
runtime parameter wire still resolves palette colors to RGBA.
Canonical opacity remains scale-three thousandths (0.5 is 500); the retained host
`opacity` key remains byte alpha for binding compatibility. Uniform padding and
border widths remain separate from edge overrides, and explicit border-width
presence is retained. Gradient/shadow values preserve nested theme tokens,
ordered duplicate stops, palette/default identity and alpha until native
projection. Canonical utility syntax accepts explicit `none`; rich payloads are
typed values, not CSS gradient strings or dynamic slots. Active color depth is
applied at retained handoff. Cell gradients use the owning background; cell
shadows are omitted, not advertised as hard-shadow rendering.
Extension 0.3 declares rich context values in
`spec/sytui/style-extensions.json`; earlier revisions refuse rich values even
when the value is explicit `none`. Nested rich color tags follow registry color
grammar, distinct from the extension's top-level semantic-color tags. Bundle 0.4
carries rich values and requires registry 0.5 for them. Palette theme values,
parameter defaults and static declarations still require at least registry 0.4.
Catalogue 0.15 adds the public sizing, direction and radius utility aliases while
retaining the byte-identical 0.14 archive. Catalogue 0.14 reports the actual retained attribute routes. Text decoration
admits `none` and `underline`; unsupported overline/line-through values refuse
instead of silently disappearing. Scalar semantic names remain intact at the
retained handoff, distinct from fully resolved rich colors.
The bundle grammar and rich golden vector live in `spec/sytui/style-bundle.json`.
Regenerate its vector with the engine `regenerate_bundle_artifacts` ignored test
after an intentional bundle revision.
The private resolved paint encoding is SIR2; geometry belongs to the renderer,
not the canonical rich payload.
Regenerate catalog vectors and the manifest digest with
`node scripts/build/cargo-dev.mjs test -p sytui-engine-style --lib regenerate_catalog_artifacts -- --ignored`,
The writer reuses the manifest conformance serializers; historical manifests stay unchanged.

Regenerate native authoring palette, variant-order and breakpoint data with
`node scripts/spec/generate-native-authoring-data.mjs --write` after changing their
first-party source tables. `pnpm run native:authoring-data:check`, also included in
`pnpm run check`, verifies byte freshness without network access.

Responsive utility thresholds accept `px`, `rem` and `em` under the existing
logical-viewport convention (`rem` and `em` use 16 units). Fractional bounds
compare against integer viewport dimensions without premature rounding:
`min-[640.5px]` starts at 641, while `max-[640.5px]` includes 640. Evaluation
requires current native viewport evidence; missing/stale evidence and invalid
geometry remain inactive. Delimited variant payloads retain their original
source spans and the tokenizer's nesting, control-character and size limits.

JSX native handoffs must capture the normalized element's raw recipe, variant,
class, utility, condition and typed-style channels before semantic compilation.
The internal raw-input validator is shared with ordinary JSX compilation;
computed presentation styles cannot recover those source channels. Component
helpers retain their existing merge and replacement precedence.

`parseCssStylesheet(css, { valueMode: "syntax" })` retains uninterpreted values,
interior token trivia and global UTF-8 ranges for native admission. Typed value
parsing remains the default. Native adapters must use numeric representation
strings rather than rounded JavaScript values and project a closed syntax
packet; the parser's source-map helpers are not wire data.

`encodeCssStylesheetSyntax(css)` produces the bounded standalone syntax packet
for `sytui_protocol::decode_stylesheet_syntax`. The decoder validates the whole
envelope before exposing borrowed nodes/tokens; it allocates no owned AST.
The independent `spec/sytui/stylesheet-syntax.json` revision does not enable a
session mutation or stylesheet rendering. Native matching, value admission and
resident accounting remain separate requirements. Run `pnpm --filter=@synthryn/sytui` run style-source:check
(also included in `protocol:check`) for generated freshness and
`pnpm --filter=@synthryn/sytui` run style-source:update after an intentional versioned manifest change.

The standalone `style-authoring` packet carries original node channels and
theme data, including ordered recipe variants, without evaluating them. Its
private JSX encoder snapshots bounded own data properties; the Rust decoder
validates the complete envelope before returning borrowed values. Ill-formed
UTF-16 strings and keys refuse instead of being replaced during UTF-8 encoding.
`OwnedStyleAuthoring` retains immutable packet bytes and their validated root
index, so shared queued/retained owners can borrow views without rescanning the
envelope. Admit its backing charge before construction and each logical clone;
retire that charge only after dropping the owner. It does not own a second AST.
Packet validity does not admit nested style semantics or enable a session
mutation. Pass validated borrowed node/theme views to
`sytui_engine::compile_style_authoring` with current native evidence and the
existing shared `RichStyleBudget`. The assembler validates original channels,
resolves ordered recipes and utilities through the canonical cascade, and
returns owned retained properties with their conservative reservation.
Implicit catalogue defaults are not promoted to authored declarations. Drop the
returned map before retiring its reservation with `release_after_drop`; clones
and subsequent native owners require their own admission. This standalone API
does not add a session mutation or perform stylesheet matching.
Fresh retained-map reservations account for whole B-tree nodes, key storage and
value backing. Their occupancy bound follows the pinned Rust implementation;
revalidate it when changing the compiler or adding removals to projection.
Partial rich-value accounting in mixed legacy maps remains entry-based. Neither
bound changes the shared resident limit or substitutes a process-RSS estimate.

Component layout defaults must remain below utility and inline declarations.
`Stack`, `Panel`, `Sidebar` and `Navbar` preserve those defaults through the
component-variant channel. Supplied Stack direction/gap, supplied Sidebar width
and controlled collapsed width remain inline; Row/Column keep their explicit
orientation. Caller variants and part styles retain their existing precedence.
Do not globally reclassify `mergeLayout` patches: controlled geometry and
interaction constraints are not presentation defaults.

Native slice 0.13 added original-source transactions at mutation revision 0.7
and core scene revision 0.12. Native slice 0.15 now binds core 0.13's expanded
semantic role vocabulary without changing mutation revision 0.7. `SetStyleAuthoring` owns a node's
original packet, while `SetStyleAuthoringTheme` owns the session theme and
explicit light/ASCII preferences. Use budgeted engine or native-session commits.
Compilation observes the prospective tree, theme and generation-bearing native
context before publication. Unknown relationship observations remain unknown.
Capability snapshots also preserve unknown or conflicting observations for style
predicates. Output authorization remains fail-closed unless support is confirmed.
Replacement, deletion, disposal and discarded presentation retain or retire
all source, metadata and computed-map owners through the existing 4 MiB ledger.

An empty node packet remains an owner; absence removes it and its derived map.
Theme removal with remaining source owners refuses atomically. Original-source
nodes cannot mix direct `SetStyle`, `RemoveStyle` or `SetStyleClasses` operations;
remove their source before using retained-style mode. This low-level source
mode does not add stylesheet matching or replace the retained motion-frame
transport. Node's wire codec carries the new records.

From mutation protocol 0.6, typed nullable gradient/shadow values in `SetStyle`
are used instead of delimiter-encoded text. Preserve default, ANSI16, ANSI256 and RGBA identities
until native renderer projection; parameter palette colors also retain their
identity. Stops remain ordered (including duplicates), with 1..256 stops and
positions in 0..10000. Shadow offsets are signed; blur and spread keep their
existing style bounds. Explicit `None` differs from removing a declaration.
Wire admission does not replace retained/render scratch lifetime accounting.

Native wire commits use `MutationBatch::scan_with_limits` before constructing
owned mutations. The borrowed scan supplies the transaction and conservative
queue charge; the session checks state, recovery, queue and byte limits under
its admission lock before consuming the scan with `decode`. Rejection leaves
pixel authority and queued work unchanged. The encoded-payload charge remains
a legacy proxy, not proof of rich retained or renderer heap residency.

From native slice 0.12, rich values and their conversion containers are charged to
that same 4 MiB session limit. Queued, presented, discarded and executing owners
remain charged while alive, including old/new clone overlap, retained paint,
clip-validation scratch and gradient conversion buffers. Canonical theme,
computed provenance/dependencies, compilation, program and cache owners also
remain charged, including cache owners after a node clears its classes.
Reservation precedes
allocation; release follows destruction. Quota refusal fails the frame rather
than selecting a successful cell fallback. Disposal and worker failure do not
release live in-flight owners early. Pixel resources and terminal output keep
their existing independent budgets; this ledger is not a process-RSS limit.
