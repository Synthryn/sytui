# @sytui/extension-host

Private supervised Component host for SyTUI incubation. It admits a closed
value-only Component manifest, computes the effective capability intersection,
and drives an injected isolated runner through an injected deadline gate.

The first world denies imports by default and has no filesystem, network,
process, environment, clock, randomness, clipboard, terminal, raw-control, or
broad WASI authority. It enforces immutable numeric resource limits, current
instance/generation/revision identity, terminal task outcomes, host-owned
failure placeholders, rolling event and restart windows, and a finite restart
breaker. Hosts can inject a monotonic millisecond clock for deterministic quota
tests; the default clock is the host wall clock.

This package is not a Wasm sandbox or a terminal backend. Its production
loader, `loadComponentRunnerHandle`, executes only the exact verified artifact
bytes in a dedicated child process and a deny-by-default `vm.SourceTextModule`
context. Artifact functions and thenables stay in that process; the host only
exchanges length-prefixed JSON frames over private standard streams. The
artifact can import only the exact `sytui:*` identifiers admitted by the
manifest and host policy; Node built-ins, unadmitted dynamic imports, `process`,
`require`, `parentPort`, timers, clock, randomness, WebAssembly, and host
objects are unavailable. The child receives a minimal environment and explicit
V8/OS stack limits where the platform supports them. Production admission also
requires a verified OS process boundary and Node permission mode. macOS uses a
`sandbox-exec` profile with deny-by-default file/network/process rules, an
explicit exact-file runtime/library allowlist, a fixed `OPENSSL_CONF=/dev/null`
environment, and descendant process creation denied. Linux uses `unshare` user,
private mount, PID, network, IPC, and cgroup
namespaces, pivots into a fresh tmpfs root with only the runtime files mounted,
then lazily detaches the entire old root tree (including inherited container
submounts) before replacing the namespace-init shell with the runtime as PID 1.
Mount-setup and PID-namespace admission failures identify
the failing allowlisted check without exposing subprocess paths or stderr.
The namespace probe reopens its exact sealed runtime through `/proc/self/exe`
because a memfd's `process.execPath` is not reopenable. Its child explicitly
enables Node permission mode because inherited allow flags alone cannot start
Node. Child PIDs must be canonical positive integers greater than 1, including
PIDs beginning with 1. Linux also
requires a writable cgroup v2 memory controller; a pre-admission pipe moves
the launcher into the cgroup before `unshare` can fork, and the cgroup accounts
and kills the artifact process and every descendant. The launcher probes
filesystem, Unix-socket, network, process, namespace, cgroup, and stack-limit
denial before admitting a cell. Windows and other platforms, Linux hosts without the
required cgroup delegation, and runtimes without Node permission mode are
refused before artifact evaluation; there is no ambient-process fallback. The
first ready frame only proves the fixed bootstrap is alive. Artifact module
evaluation and its runner factory are deferred until the deadline-bound start
request, and a bounded spawn-to-ready watchdog terminates a failed bootstrap.
`memoryBytes` is a total cgroup memory ceiling on Linux and an observed total
child-process RSS ceiling on macOS; macOS terminates the child when a sample
crosses the ceiling, so a brief sampling overshoot is possible. RSS checks use
one bounded shared monitor, never one process-list command per component.
Unavailable accounting fails closed. Profiles below 64 MiB of process memory
or 1 MiB of stack are rejected because they cannot represent this boundary.
The launcher applies the requested V8 stack limit and verifies the POSIX shell
stack limit before starting the bootstrap. This is a defence-in-depth execution
boundary, not a claim of a formally verified sandbox; keep the loader behind
host trust and a separately reviewed runtime policy. Artifacts must export a
`createComponentRunner` function (or a default runner factory) whose returned
value implements the supervised runner contract.
Manifest imports and capability scopes are host-admitted data and do not grant
ambient process authority. The no-authority statement applies to artifact code:
the SyTUI host itself opens private runtime paths and spawns the isolated worker
that executes it; those host operations are not authority granted to artifact
code.

Deterministic fixtures use the explicit private
`createComponentRunnerHandleForTest` entrypoint in the source tree. It is not
exported from the package root and accepts callback closures only for tests.

Cursor-recovery fixtures freeze the cleanup clock when asserting completed
filesystem work, so Linux journal sync latency cannot consume the startup
deadline. Portable relocation seams also check restored cursor bytes and inode
identity separately from native Linux atomic-retirement coverage.

Orphan-reclamation fixtures wait for the first runtime's complete path before
starting a second runtime in the same root: startup admission uses an exclusive
cleanup journal transaction. Probe admission failures retain their stderr
diagnostics rather than exiting with a silent numeric status.

Component hosts enforce the independent extension API line by default. A
manifest declares an `extensionApi` major.minor comparator range, and admission
refuses missing, malformed, or incompatible ranges with a typed remedy before
runner startup. The host API version can be pinned with `extensionApiVersion`
for compatibility tests and staged rollouts.

For migration fixtures only, a host may explicitly set
`legacyExtensionApiCompatibility.expiresAt` to a canonical UTC timestamp. The
window is checked at admission and refuses expired manifests. Production
policies must omit this field; it is not a compatibility promise.

Runner failures never cross the boundary as thrown guest errors. Lifecycle
calls are serialized, failures produce a host-owned placeholder, and a
rejected cleanup attempts `forceDispose` while remaining pending until a
later stop is acknowledged. Deadline disposal is terminal and idempotent; a
force-disposed runner is never reused for restart, so callers must create a
new supervisor with a fresh isolated runner.

`dispatch` accepts canonical JSON text only. The host checks UTF-8 frame size
and a bounded pending-frame budget before queueing or parsing it; JavaScript
object input is rejected without traversal.

The host also exposes an app-local component-slot scope. A scope is created
from SDK declarations and optional JSON overrides, resolves defaults without
executing them, and is isolated to the caller. There is no process-global slot
registry or in-process plugin loader.

## Canonical component admission recipe

Use the public `admitComponentHost` boundary before creating a supervisor. The
host-defined built-in vocabulary is deliberately small and exact:

| Import ID                 | Capability               | Scope      |
| ------------------------- | ------------------------ | ---------- |
| `sytui:diagnostics/write` | `diagnostics.structured` | `instance` |
| `sytui:task/timer`        | `task.timer`             | `instance` |

Applications may add an exact pair in the form
`sytui:application/<name>/(command|snapshot)` and
`application.<name>.(command|snapshot)`. The import must be present in
`importAllowlist`, declared by the manifest, and present in all three policy
sets (`supportedCapabilities`, `applicationCapabilities`, and
`userCapabilities`). No other import or capability spelling is admitted.

```ts
import { createHash } from "node:crypto";
import { serializeCanonicalJson, SYTUI_CORE_REVISION } from "@sytui/spec";
import {
  admitComponentHost,
  createComponentExecutionGate,
  createComponentSupervisor,
  loadComponentRunnerHandle,
  type ComponentHostPolicy,
  type ComponentManifest,
  type ComponentRunnerArtifact,
} from "@sytui/extension-host";

const currentPlatform = process.platform === "win32" ? "windows" : process.platform;
const provenanceDigest = "e".repeat(64);
const semanticHash = "d".repeat(64);
const artifactSource = [
  "export default function createComponentRunner() {",
  "  return {",
  "    start: async () => {",
  '      await import("sytui:diagnostics/write");',
  '      return { kind: "ready", memoryBytes: 1, imports: ["sytui:diagnostics/write"] };',
  "    },",
  '    turn: async () => ({ kind: "trap", trapCode: "example.turn" }),',
  "    stop: async () => undefined,",
  "    forceDispose: () => undefined,",
  "  };",
  "}",
  "",
].join("\n");
const artifactBytes = Buffer.from(artifactSource, "utf8");
const artifactDigest = createHash("sha256").update(artifactBytes).digest("hex");
const manifest: ComponentManifest = {
  manifestRevision: "0.1",
  packageId: "example.component",
  artifactVersion: "1.0.0",
  artifactDigest,
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  semanticHash,
  extensionApi: ">=0.4 <0.5",
  contributionId: "example.surface",
  installationId: "example.installation",
  instanceId: "example.instance",
  displayName: "Example component",
  extensionClass: "component",
  imports: ["sytui:diagnostics/write"],
  capabilityRequests: [{ capability: "diagnostics.structured", required: true, scope: "instance" }],
  resourceProfile: {
    profileId: "default:0.1",
    revision: "0.1",
    memoryBytes: 64 * 1024 * 1024,
    stackBytes: 1024 * 1024,
    executionMicros: 250_000,
    hostCallMicros: 250_000,
    messageBytes: 4096,
    sceneNodes: 8,
    sceneDepth: 8,
    pendingTasks: 2,
    eventsPerSecond: 8,
    outputBytes: 100000,
    terminalOperations: 0,
    writeBoundaries: 0,
    persistentStateBytes: 0,
    restartsPerMinute: 2,
  },
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "Example", source: "https://example.test/sytui" },
  provenanceDigest,
};

const artifact: ComponentRunnerArtifact = {
  artifactBytes: artifactBytes.toString("base64"),
  artifactDigest,
  manifestDigest: createHash("sha256").update(serializeCanonicalJson(manifest)).digest("hex"),
  semanticHash: manifest.semanticHash,
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  platform: currentPlatform,
  provenanceDigest,
  publisher: manifest.publisher,
  imports: manifest.imports,
};

const policy: ComponentHostPolicy = {
  importAllowlist: [{ importId: "sytui:diagnostics/write", capability: "diagnostics.structured" }],
  supportedCapabilities: ["diagnostics.structured"],
  applicationCapabilities: ["diagnostics.structured"],
  userCapabilities: ["diagnostics.structured"],
  resourceLimits: manifest.resourceProfile,
  extensionApiVersion: "0.4",
  trustedArtifact: artifact,
};

const admission = admitComponentHost(manifest, policy);
if (!admission.ok) throw new Error(admission.error.code);

const executionGate = createComponentExecutionGate();
const loadedHandle = loadComponentRunnerHandle(artifact);
if (!loadedHandle.ok) throw new Error(loadedHandle.error.code);
const supervisor = createComponentSupervisor(manifest, policy, loadedHandle.value, executionGate);
if (!supervisor.ok) throw new Error(supervisor.error.code);

const started = await supervisor.value.start();
if (!started.ok) throw new Error(started.error.code);
const turn = await supervisor.value.dispatch(
  serializeCanonicalJson({
    instanceId: manifest.instanceId,
    generation: started.value.generation,
    expectedRevision: null,
    payload: { command: "demo" },
  }),
);
if (turn.ok || turn.error.code !== "SYTUI_COMPONENT_TRAP")
  throw new Error("unexpected turn result");
const restarted = await supervisor.value.restart();
if (!restarted.ok) throw new Error(restarted.error.code);
const closed = await supervisor.value.close();
if (!closed.ok) throw new Error(closed.error.code);
```

The `trustedArtifact` field is an optional, host-owned input to admission and
is required when creating a production supervisor. It is not copied into the
returned public policy value. `ComponentRunnerArtifact.artifactBytes` is the
complete module byte sequence encoded as canonical standard base64: use the
RFC 4648 alphabet, include required `=` padding, and include no whitespace or
data-URI prefix. Compute `artifactDigest` as lowercase SHA-256 over the
decoded bytes. Compute `manifestDigest` as lowercase SHA-256 over the exact
canonical JSON serialization of the complete manifest. The host rechecks both
digests, identity, platform, provenance, publisher, and imports before process
startup; malformed artifact input returns a typed redacted
`SYTUI_COMPONENT_INVALID_INPUT` result from `loadComponentRunnerHandle`.

For a registry package, admission requires the manifest identity, artifact
digest, registry reference, and provenance digest to match a host-owned record.
Contract compatibility uses the explicit `extensionApi` range and
`extensionApiVersion`; missing or incompatible ranges are refused rather than
guessed. When the SDK declarative loader is used for value-only packages,
malformed nested records return a typed, redaction-safe JSON Pointer in
`received`, for example `<invalid-at:/manifest/capabilityRequests/0/scope>`.

## Private runtime cleanup journal

On macOS and Linux, cleanup stages are serialized by a fixed, close-on-exec
`flock` below the current user's `0700` private runtime root. The two-slot,
checksummed journal is bound to that root's device, inode, and UID. Cleanup is
attempted before new stage capacity is reserved and is bounded to 4,096
filesystem operations or 250 ms per attempt. A workload-sized payload can
therefore require more than one retry.

Journal outcomes are stable: `disposed`, `retained`, `busy`, `budget`,
`unknown`, `cap`, `unsupported`, and `conflict`. `busy` and `budget` mean retry
after the current cleanup transaction exits. For `unknown`, `cap`, or
`conflict`, stop SyTUI processes, inspect the exact attested root, and manually
remove only confirmed residue. Windows returns `unsupported`; there is no
path-based fallback.

Migration recognizes only the prior `.sytui-remove-*`,
`.sytui-ownerless-reclaim-*`, `.sytui-owner-backup-remove-*`, and exact trash
receipt publication/retirement stage formats. Each recognized stage is
migrated and synced separately. Malformed, mixed, newer-schema, root-mismatched,
or unrelated entries are retained unchanged for inspection. The journal does
not claim authority over hostile same-UID processes, general path deletion,
age-based cleanup, or process-generation tokens.

Linux removal records advance from `prepared` to `moved` through
descriptor-bound, no-replace retirement and synced publication. Interrupted
publication recovers only consistent records from a dead or reused owner;
foreign collisions remain untouched. Rollback restores only the exact staged
identity into an absent original slot, retaining the record-bearing removal
stage for recovery. Ownerless recovery also reclaims attested sibling removal
stages when retirement has already removed the original `directory` slot.
Uncertain entries remain staged.
Empty-directory removal checks the retained directory before allocating a
stage. A nonempty quarantine, including preserved owner-backup recovery state,
stays at its attested location rather than moving a journaled ancestor.
Read-only runtime directories regain owner write permission through an
identity-checked descriptor before cross-parent retirement on both platforms.
Cursor retirement uses the same bounded journal at the attested cursor root,
retaining relocated directories for manual recovery rather than deleting them.
Other POSIX platforms retain their existing guarded recovery behavior.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.

The extension-host suite uses one Vitest worker. Its cold-start test still
launches at least two independent hosts concurrently, capped by the shared
worker budget (two hosts in CI, up to four locally).
Cleanup-boundary probes use the same bounded child-process runner and cold-start
test deadline rather than the shorter in-process test deadline. Probe timeouts
include bounded process reaping.

Cleanup progress fixtures freeze the monotonic cleanup clock when asserting
work-budget continuation or completion in one startup. This keeps filesystem
throughput out of those assertions while retaining work limits and explicit
fault injection. Receipt publication and finalization have independent 25 ms
budgets, so increasing only the outer cleanup deadline does not make a
work-budget continuation fixture deterministic. Portable descriptor seams
reimport startup under Linux's deadline policy; packed process-identity checks
use the real platform's token format (decimal Linux start ticks or a macOS
SHA-256 digest).
