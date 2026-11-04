# @sytui/host-node

Owns the first Node terminal host, parser, writer, capabilities, mode leases,
and restoration boundary. Only this package may own terminal handles or create
terminal bytes.

`InputParser` is the incremental, native-free input boundary exposed by this
package. It accepts bounded byte chunks, preserves state across reads, and
emits normalized key, text, paste, mouse, focus, reply, resize, signal, EOF,
control, and typed error events. `SerializedWriter` is the sole offset-tracked
output queue, and `ModeLeaseManager` ref-counts surface-owned terminal modes.

`TerminalSession` composes those boundaries into one lifecycle owner. It
requires complete frames after resize, route changes, suspend/resume, or
uncertain output; it advances a baseline only after every byte is accepted and
restores owned modes in reverse order during close.

Render publication awaits pointer cancellation against the previously accepted
interaction snapshot before writing and accepting its replacement. For a native
candidate, Rust layout is staged under the same publication lease and matched to
the host frame, scene, session, root and viewport before testing capture eligibility.
Native output waits for that decision; preliminary semantic geometry is never
used to decide cancellation. Async command handlers receive cancellation through
the async dispatch path; unchanged eligible capture remains active even when the
pointer moves outside its track.
A cancelled staged frame is drained without presentation before its replacement
is prepared. Native rollback scheduling is deferred across that replacement so
an older applied witness cannot be superseded before it drains.
Frame-only renders that explicitly reuse accepted artifacts do not stage another
native layout; they retain the existing interaction geometry.
Reentrant callbacks may request another render without waiting on their own
publication. A fire-and-forget interaction close is accepted inside its callback;
awaiting that callback's own close rejects with `SYTUI_REENTRANT_QUEUE_WAIT`.
Close joins actual callback and renderer settlement, including work whose caller
has already observed cancellation. Embedding lifecycles may supply their bounded
callback cancellation join; native teardown still reports unsettled callbacks as
uncertain. Asynchronous input waits for render finalization; synchronous input
remains fail-closed during that publication.
The close promise distinguishes observing teardown from requesting it.
Publication control registration is kept separate from the private publication
bridge to avoid runtime import cycles. Both internal modules ship with the host;
they do not restore the retired render engine or add public entrypoints.

## Native artifact availability

Rendering requires a packaged Rust Node-API artifact; consumers do not need a
Rust compiler. Artifact configuration format `0.2` separates
`requiredReleaseCells` from the full eight-cell implementation catalog. Linux x64
glibc is the sole required CI/release cell. Optional artifacts can be absent,
but every included artifact retains checksum, authenticated provenance and clean
release-reproducibility checks. A Linux-only aggregate does not fabricate a
Darwin compatibility artifact or sidecar.

Linux and macOS are active runtime support targets. Target status and Linux-only
CI do not establish release qualification for either platform or every
architecture. Windows, ARM and musl implementations remain cataloged with
unverified cells; WSL2 is the intended Windows development route, not a Windows
integration claim. Loading an unavailable selected cell fails closed, without a
download or JavaScript renderer fallback.

## Native hit geometry

`NativeInteractionGeometry.hitRegions` describe native applied hit geometry,
not a semantic-state projection or a mirror of `Button.disabled`. The optional
`pointerEvents` and `disabled` values may differ from semantic hit-region
policy. Use current semantic interaction artifacts and validated native
routing to determine effective input eligibility; raw geometry fields alone
are not sufficient authority to admit input.

Screen ownership is explicit: `screenMode` defaults to `"alternate-screen"`;
`"main-screen"` keeps the primary buffer, and `"split-footer"` renders into a
footer whose `footerHeight` defaults to 12 and is capped to the current
terminal height. `externalOutputMode: "capture-stdout"` is valid only for
split-footer and queues configured output in FIFO order before the next footer
frame. `TerminalScreenGeometry` reports renderer dimensions separately from
the complete terminal dimensions. Set `remote: true` for custom streams when
local terminal environment hints must not be inherited.

Every CSI, OSC, DCS, APC, UTF-8, paste, text, and event stream has an explicit
limit. Incomplete sequences can be advanced by an injected monotonic timestamp;
route generations quarantine delayed bytes from a previous terminal owner.
Unsupported controls are consumed as controls and never become application
text. Native frame admission is the frame-to-transaction boundary: plain output
is control-free, ANSI is conservative, and named terminfo profiles are resolved
by the owning native session.

Native facade commits use Rust-owned layout preparation before presentation.
`deferPresentation()` selects this boundary before the first commit; after
draining the prepared witness, `presentCommit(transaction, discard)` either
writes the frame on the native worker or discards it without terminal output.
Native slice revision `0.9` introduced this contract. A discarded geometry probe
retains mutations for successor deltas, but never replaces presented input
authority; the successor repaints from a reset output baseline.
Revision `0.11` uses tagged overlay commands. `kind: "retained"` supplies
`retainedRoot` and its final `x`/`y` origin; it cannot supply width, height or
clipping overrides. Rust measures current descendant geometry on each commit,
preserving scroll state and translated ancestor clips. `kind: "rectangle"`
requires independent width, height and `clipToOwner`, without `retainedRoot`.
Invalid or conflicting commands fail before geometry publication.
Pointer cancellation settles before that decision. Native failures and disposal
reject pending layout publication rather than retaining its application lease.
Renderer-owned `close()` requests are allowed, but awaiting their own teardown
rejects with `SYTUI_REENTRANT_QUEUE_WAIT`.

Standalone Escape has its own ambiguity window: `standaloneEscapeTimeoutMs`
defaults to 50ms. This keeps cancellation responsive while allowing sequence
bytes or an Alt-key suffix arriving within the window to join the ESC prefix.
Increase it for transports that split prefixes with longer delays; bytes arriving
after the window are separate input. Configure native sessions with
`createNativeSession({ standaloneEscapeTimeoutMs: 100 })` (positive uint32).
Rust callers use `InputParserLimits.standalone_escape_timeout_ms`; native-free
`InputParser` callers use `limits.standaloneEscapeTimeoutMs`. The independent
`sequenceTimeoutMs` / `sequence_timeout_ms` still defaults to 5000ms for
incomplete multi-byte records, including bracketed paste. Native deadline
metadata carries Rust's record `origin` and selected `timeoutMs`; the host
anchors a new origin to its feed arrival, preserving it only for that record.
The native slice 0.8 contract requires both fields; rebuild older native
artifacts instead of mixing receipt revisions. Host timers chain bounded waits
to support the full positive uint32 option range without Node timer overflow.

OSC 8 is an opt-in presentation feature, not a general URI transport. The
encoder emits hyperlinks only for control-free `http:`, `https:`, and `mailto:`
URIs. Other link metadata, including `file:`, `javascript:`, and `data:`
schemes, remains visible as plain text and never becomes terminal hyperlink
bytes. This host-side filter is the security boundary; `CellFrame` remains a
terminal-neutral semantic value.

`CapabilityLedger` resolves independent per-feature evidence for one route and
capability epoch. User disable and end-to-end observations take precedence;
conflicting peers, identity-only hints, silence, and stale evidence stay
unknown. `ProbeBroker` starts typed optional queries only after the first usable
frame, holds one exclusive parser lease, bounds replies and time, and
quarantines stale route, epoch, and lease tails. Probe queries contain no
terminal bytes. Native POSIX handles and ConPTY adapters remain separate host
responsibilities.

`AccessibilityNativeHost` is an optional injected transport seam for a
cooperating native host. It carries the Rust-owned role/name/state snapshots
and validated actions only; it does not include AccessKit, UIAutomation, or
AT-SPI, claim physical OS or screen-reader support, or become a requirement for
PTY, SSH, rendering, input, or scheduling. A cooperating host must provide its
own platform bridge and evidence before making an OS accessibility claim.

The native host transport selects an exact accessibility contract revision:
0.5 emits the current wire identity; 0.4 uses an explicit field-preserving
adapter and is admitted only after the current closed schema validates its
shape and unsigned 64-bit values. Incoming 0.4 actions are upgraded to 0.5 only
after that validation. Revisions 0.2 and 0.3 retain their role-limited legacy
adapters; omitting the selection deliberately defaults to 0.2. Unsupported
revisions fail with a contract-mismatch error rather than falling back.

`createLineAccessibilityHost` adds a host-neutral newline-delimited adapter for
controlled integrations and tests. Its injected `writeLine` callback receives
canonical JSON without the trailing line feed. Call `announce()` first, then
feed the peer's `hello` line before publishing a projection. The negotiated
line carries focus, values, redaction markers, live-region updates, and
validated action/resync messages. Limits cover each line, partial input, and
one feed call; malformed or unnegotiated input fails closed. The adapter owns
no OS accessibility API and is not evidence of screen-reader or platform
support.

`createRouteScopedClipboardProvider` supplies an injected native clipboard
provider or an explicitly enabled OSC 52 transport. Route ID and generation
must match on every operation; stale operations fail closed. OSC 52 encoding is
pure and bounded, uses direct BEL-terminated sequences for mobile/Termux
routes, and wraps tmux routes with the tmux passthrough envelope. OSC 52 read
and write policy is disabled by default; every read requires a direct user
gesture, writes require a user gesture, and private payloads remain denied
unless the host explicitly allows them. This module does not spawn a process or
write terminal output itself.

`createSshSessionServer` is the bounded admission adapter for already
authenticated SSH-like channels. It creates one isolated remote session per
accepted channel, forwards only the terminal environment allowlist, and never
listens, authenticates, launches a process, or ends/destroys a caller-owned
channel. Disconnect callbacks are detached after lease and listener cleanup;
their rejection or settlement cannot hold the session open.
Each package copy keeps a private lease token and rejects resources marked by a
different copy, so duplicate copies require a fresh stream. Arbitrary
same-realm code that runs before host admission is outside the JavaScript trust
boundary.

This package is a supported low-level host for controlled SyTUI consumers, not
a public stability promise. Read the [support and handoff
matrix](../sytui/STABILITY.md) for the Node baseline, route behavior, lifecycle
ownership, and terminal cells that remain unclaimed until physical matrix
testing is complete. A route that cannot prove its capabilities falls back to
control-free output rather than guessing.

## Native completion receipts

A native session can report where the Rust worker spent time on a commit. It is
opt-in and never changes commit events, output, or their order:

```ts
session.enableCompletionReceipts?.(); // affects commits admitted afterwards
const commit = session.commitWithContext?.(bytes, context);
session.waitForCommit?.(commit.transaction);
const receipt = session.completionReceipt?.(commit.transaction);
// { applyMicros, styleMicros, layoutMicros, compositionMicros, damageMicros,
//   outputMicros, receiptMicros, schedulingMicros, totalMicros }
```

The eight phases partition the worker commit path (exactly one runs at a time)
and sum to `totalMicros`, measured on one Rust monotonic clock in whole
microseconds; do not subtract them from JavaScript timestamps. Apply is the
style-state evidence and mutation batch, Style the paint-list build, Layout the
solve plus interaction geometry and hit regions, Composition graphics planning
and screen lowering, Damage the selection overlay and diff, Output ANSI
encoding and the terminal write, Receipt event and applied-frame assembly with
resident accounting, and Scheduling output-queue waits, publication, and ready
signaling. The receipt
stays readable after its event is drained. `null` means none is retained (the
commit predates `enableCompletionReceipts`, failed, or was evicted: a session
keeps the newest 256). Reading before arming throws. Disarmed sessions create no
recorder and read no clock. The retained receipts are charged, with checked
arithmetic and once per transaction, against the completed-event byte limit.

## Native frame inspection

A native session can publish engine producer counts for the latest committed
frame: layout work since the previous observed frame, how the composed screen's
cells were styled (default, compact foreground/background, host table), and
encoder output counts. It is opt-in, bounded, redacted (counts only), and never
retroactive:

```ts
import { enableNativeFrameInspection, readNativeFrameInspection } from "@sytui/host-node";

enableNativeFrameInspection(session, true); // affects commits admitted afterwards
// ...commit, then read with the exact publication witness of the applied commit:
const read = readNativeFrameInspection(session, {
  transaction: applied.transaction,
  sessionGeneration: applied.sessionGeneration,
  sceneRevision: applied.sceneRevision,
  rootEpoch: applied.rootEpoch,
});
// read.status === "available" ? read.frame : read.refusal
```

`engineRevision` is the engine's retained revision, not the native scene
revision in the witness. Stale, disabled, unpublished, evicted (the record yields
to mandatory publication), closed, and output-unproven reads return
`status: "refused"`. A disarmed session reads no clock and scans no frame.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.

## Native development

The optional native artifact is built from the repository Rust workspace with
the toolchain pinned in `rust-toolchain.toml`. Cargo resolves the exact graph
from its configured registry using `Cargo.lock`; use the locked native gate
when changing Rust or native-host code:

```sh
npm run check:rust
```

Native development may access the Cargo registry. The package does not require
a checked-in dependency source tree for its build.

When a native artifact exposes `NativeSessionHandle.inputCaretAt`, the method
accepts a full `hitTest` receipt and returns a structural source-map boundary
for the matching applied frame. `null` means unsupported; the candidate does
not prove event admission or authorize a controller mutation. Older artifacts
may omit the optional method.

For clean-source builds on memory-constrained machines, pass an explicit low
Cargo job limit:

```sh
npm run build:native -- --cargo-jobs 1
```

The option accepts `1` through `4`; omitting it keeps Cargo's default. The
selected count is recorded in build provenance. Ambient `CARGO_BUILD_JOBS`
remains rejected. Cargo terminal display settings (`CARGO_TERM_QUIET`,
`CARGO_TERM_VERBOSE`, `CARGO_TERM_COLOR`, `CARGO_TERM_HYPERLINKS`,
`CARGO_TERM_UNICODE`, `CARGO_TERM_PROGRESS_WHEN`, `CARGO_TERM_PROGRESS_WIDTH`,
and `CARGO_TERM_PROGRESS_TERM_INTEGRATION`) are removed from the native
producer environment because they do not affect artifacts.

## Native style inspection

A native artifact that exports `selectStyleInspection` and
`readStyleInspection` can explain the current winning styles of one node. The
semantics are computed in Rust from the producers that actually lowered the
node's classes; TypeScript validates and transports the typed result only and
never recompiles a class.

```ts
import { readNativeStyleInspection, selectNativeStyleInspection } from "@sytui/host-node";

selectNativeStyleInspection(session, hit.target); // opt in: one node at a time
// Capture is not retroactive. It starts at the node's next class lowering, so
// re-send or change the node's classes, then read against that publication:
const read = readNativeStyleInspection(session, {
  target: hit.target,
  transaction: hit.transaction,
  sessionGeneration: hit.sessionGeneration,
  sceneRevision: hit.sceneRevision,
  rootEpoch: hit.rootEpoch,
});
selectNativeStyleInspection(session, null); // disable and discard the record
```

A read is `available` (winners per property with their declaration index and
origin, assignment provenance for the retained keys, retained class/inline
merge, and authored-token variant activity) or `refused` with an explicit
reason: `closed`, `unselected`, `foreign-target`, `stale-target`,
`unknown-target`, `output-unproven`, `unpublished`, `evicted`, or
`stale-witness`. A refusal never mutates anything. Each component of an
available read carries its own `limit-exceeded` or `unavailable` refusal when
Rust could not publish it.

The payload is bounded (512 properties, 264 assignments, 256 variant tokens)
and redacted: no class text, token names, theme values, paths, or resource
bytes; values are kind codes with decimal scalars for numeric kinds only. The
optional record is charged against the native completed-event byte limit before
it is allocated and is dropped first when mandatory publication needs the
space (`evicted`). An artifact built before this feature throws
`NativeStyleInspectionUnavailableError` with a rebuild remedy; there is no
TypeScript fallback.

## Node and Bun runtime proof

`npm run runtime:smoke` packs the host, core, and spec packages, installs those
tarballs in a temporary consumer, and runs the same packed import, Node-API
ABI, session lifecycle, and loader-error assertions in the invoking runtime.
The CI runtime cells cover Node `22.22.1` (the package minimum), Unicode 17
on Node `22.23.2`, and Bun `1.3.x` (tested at `1.3.14`). Both live Linux
runtime cells load the declared `linux-x64-gnu` artifact,
`dist/native/sytui-napi-linux-x64-gnu.node`, and call the same `create`,
`NativeSession`, `dispose`, and `isDisposed` exports; Bun has no alternate
loader, polling loop, download, or renderer fallback.
Standalone smoke commands resolve the current platform's declared artifact;
they do not require a Darwin compatibility filename or a cell environment override.

Other runtime or platform cells are unsupported until they have an artifact
and smoke result. A missing or unloadable artifact fails closed with
`SYTUI_NATIVE_ARTIFACT_MISSING` or `SYTUI_NATIVE_LOAD_FAILED`; use Node
`22.22.1` or later in the Node 22 line, or Bun `1.3.x`, rebuild the package,
and rerun the smoke command rather
than selecting a TypeScript rendering fallback.

`createNativeMotionAuthoring()` exposes the bounded Rust motion compiler. Its
typed input admits transition, keyframe, and animation records plus `full`,
`reduced`, or `disabled` policy; the host forwards the result and owns no
motion parsing, clock, scheduling, or interpolation.

```ts
const motion = createNativeMotionAuthoring();
const compiled = motion.compile({
  policy: "reduced",
  transitions: [{ properties: ["opacity"], timing: { durationMs: 300 } }],
});
```
