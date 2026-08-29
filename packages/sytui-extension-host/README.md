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
and requires a writable cgroup v2 memory controller; a pre-admission pipe moves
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

The host also exposes an app-local component-slot scope. A scope is created
from SDK declarations and optional JSON overrides, resolves defaults without
executing them, and is isolated to the caller. There is no process-global slot
registry or in-process plugin loader.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
