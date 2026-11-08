# Contributing

SyTUI changes should be focused, type-safe, and covered by deterministic tests.

## Set up a checkout

Use Node.js `>=22.22.1 <23` (Node 22) and npm 10 from the active `PATH`:

```sh
command -v node
node --version
command -v npm
npm --version
npm ci
npm run check
```

During iteration, run the narrowest package or example check that exercises
the change, then run `npm run check` before opening a change for review.

## Find the right root command

Root commands live in [`package.json`](package.json); this map groups common
routes rather than duplicating the manifest:

- `npm run check` is the root build, type, lint, format, test, and package gate.
  It does not run `npm run check:rust` or `npm run docs:check`. It runs
  `check:serial` (the canonical, ordered list of gates) as a dependency graph:
  the native and TypeScript builds overlap, then independent gates, test files,
  and pack checks run concurrently within CPU and memory budgets
  (`--jobs N` defaults to three quarters of the cores; `--memory-mb N`, `SYTUI_CHECK_JOBS`, `SYTUI_CHECK_MEMORY_MB`) and
  a per-step timing table is printed. `npm run check -- --keep-going` reports
  every failure instead of stopping at the first, `--only REGEX` runs matching
  steps plus what they need, `--skip REGEX` treats matching steps as done, and
  `--list` prints the plan. `npm run check:serial` runs the same gates strictly
  one after another.
- Forgejo's ordinary `check` job runs the canonical source gates and every
  unprivileged workspace's packed contract through `ci-check-unprivileged.mjs`.
  The `sytui` extension-admission and extension-host primordial-admission packed
  contracts run only in the Node/Bun runtime matrix on `homelab-isolation`;
  master uses the aggregate-candidate contract there instead of duplicating it
  in the artifact producer. The `check` job runs `check:serial`, one gate at a
  time, because the runner has three CPUs.
  Scheduler, graph, and parallel-runner regression tests still run through
  `test:release` in both gates; CI does not need to run the resource-hungry
  parallel gate on this constrained runner to exercise scheduler contracts.
  Lifecycle PTY suites use the shared `pty` lock and reserve all but two CPU
  slots (at least two), like the other terminal suites.

  Test-file reachability audit: workspace Vitest configurations select the
  TypeScript suites; `@sytui/testing` also includes its `.test.mjs` public-import
  contract in Vitest. Package scripts select the remaining Node suites.
  Root `test:release` includes the scheduler and benchmark driver unit tests (not
  performance campaigns). Some Node suites register tests
  indirectly: `prepared-output` registers `build-packages`, `build-style-bundle`
  registers `style-source-scan-contract`, `check-rust` imports
  `generate-linebreak-tables`, `release-check-plan` imports
  `github-packages-publish`, `release-toolchain` imports
  `release-toolchain-retained` and `local-ci-contract`, and `native-provenance`
  imports its drift and inventory suites. `ci-tier` invokes the Python cgroup
  delegation tests. Qualification selects `scripts/qualification/*.test.mjs`;
  conformance-only adapter tests remain in the dedicated CI conformance jobs.
  The delegated runtime step exports the configured Node executable as
  `npm_node_execpath`, which Bun packed checks use to authenticate Node workers.
  Packed AppShell occlusion PTY checks run their `node:test`/`node-pty` harness
  on Node, using `npm_node_execpath` in the Bun cell. As with the packed PTY
  consumers, the app child still runs on the selected runtime (Node or Bun).
  Native wake teardown uses normal Node-API callback release, allowing queued
  wakes to drain and release Bun's event-loop reference after app closure.
  Packed native provenance checks stream each gzip archive once to a private
  temporary tar snapshot, then retain the exact-member, link, duplicate-header,
  checksum, and attestation checks against that snapshot. The temporary snapshot
  is removed on success and failure. Packed-removal inventory uses the shared
  plain-ustar text reader rather than decompressing an archive for every source
  file; unsupported headers retain the per-member tar fallback.

- Focused gates include `npm run typecheck`, `npm run lint`,
  `npm run format:check`, `npm run check:dependencies`,
  `npm run check:removal`, and `npm run check:retained-host-removal`.
  `npm run format` writes files; use `format:check` to validate only.
- `npm run lint:tests` is the advisory test-quality lint, also run by
  `npm run check`. It reports constant or self-comparison assertions,
  assertions over implementation source text, and per-item loop or `every`
  assertions that pass on an empty collection. Findings never change the exit
  status; unparsable targets and lint configuration failures do. Pass paths
  (`npm run lint:tests -- packages/sytui-ui/test`) or `--all` to list every
  finding. Allow a reviewed finding with
  `// lint-tests-allow <rule>: <reason>`; rules, exemptions, and known
  false-positive limits are documented in `scripts/lint-tests.mjs`.
- `npm run test` runs root and workspace tests; `npm run pack` runs package
  checks. Use the workspace commands below for focused package validation.
- `npm run docs:check` checks generated references and documentation links.
  Regenerate component docs with `npm run docs:components:write` and
  Tailwind compatibility docs with `npm run docs:tailwind:write`, then rerun
  the check. `npm run catalogue:export` regenerates the component catalogue;
  `npm run catalogue:check` verifies its manifest and generated TypeScript/Rust projections.
- Build routes are `npm run build`, `npm run build:typescript`, and
  `npm run build:styles`; `npm run clean` removes generated build output.
  The native build keeps a read-only, content-authenticated snapshot of the
  pinned Rust toolchain at a path derived from its identity
  (`sytui-producer-toolchains-<uid>` under the system temporary directory), so
  Cargo reuses dependency builds between runs. Every build re-authenticates it
  and fails closed on a modified, symlinked or foreign entry; delete it only
  while no build is running.
- Specialized consumer and release routes include `npm run bundle:local`,
  `npm run test:conformance`, `npm run release:check`,
  `npm run publish:dry-run`, and `npm run ci:local`. Check the root manifest
  for the exact inputs and effects before using one.

The portable dense-community fixture checks exact mutation bytes and Rust frame
and geometry receipts across seven update, scroll and resize steps. Reference
revision 2 reserves both authored media rows: dense cards occupy seven rows with
media or five without it; the compact card occupies six. Reference changes need
an independent sizing control and complete receipt agreement, not hashes copied
from a failing run. Keep the canonical mutation bytes and resource bounds intact.

The AppShell PTY probe prints its bounded child failure receipt when the child
exits unsuccessfully, including the operation, public error summary, interaction
state, and native diagnostics. It never prints arbitrary child exception text.
Set `SYTUI_TEST_EVIDENCE_DIR` to an existing private directory to retain the
transcript and receipt; `SYTUI_TEST_PTY_FILTER=app-truecolor` selects the truecolor
case for repetition. Physical output retries yield between full-queue attempts
within the existing deadline and write-call budget so the PTY reader can drain.

## Run the Linux CI check locally

With Docker and [act](https://nektosact.com) installed, run the workflow's
Linux `check` job locally:

```sh
npm run ci:local
```

The wrapper explicitly admits the full `check` job under Act, including on
`dev`, without changing its branch tier or simulating a master/release event.
Direct `act push -j check` does not opt in; use `npm run ci:local`.

On a fresh checkout, run `npm run ci:local -- --action-offline-mode=false`
once to prime act's action cache; subsequent runs use the offline default.
The pinned runner image runs as uid/gid 1000 without the host Docker socket.
It uses Linux ARM64, so Apple Silicon runs natively; x86_64 hosts need emulation.
Act sets `RUNNER_TEMP` to `/tmp` inside its job container, and the check job pins
`TMP`, `TEMP`, and `TMPDIR` there so tool-created temporary files stay in the
container too. Act's
`--rm` removes job containers and volumes after workflow failure; the local
wrapper's exit trap removes its staging container, per-run Git volume, and only
the isolated Git store created for that invocation. The runner image and Act
action cache intentionally remain for reuse.

Native provenance treats `ACT=true` plus `SYTUI_GIT_DIR` as the local isolated
checkout opt-in, and verifies that store and the physical workspace before
granting directory trust. Hosted Forgejo also sets `ACT=true` but uses its normal
checkout without that local-only store. Native Git inspection still ignores
inherited Git configuration and rejects dirty or untracked build inputs.

This container lifecycle is separate from host-local SyTUI cleanup. Do not sweep
host temporary directories or delete paths marked `Preserved`; same-UID host
cleanup remains fail-closed and unchanged.

Cleanup tests must account for the durable journal slots and lock left in an
otherwise reclaimed runtime root. Linux procfd paths name retained descriptors;
keep their identity checks instead of reopening those links with `O_NOFOLLOW`.
Same-root concurrent hosts can receive `SYTUI_PRIVATE_RUNTIME_CLEANUP_BUSY` and
must retry admission after the active transaction exits. Persistent retained
residue is not retryable admission.
The runtime setup teardown test allows its bounded child Vitest and Python
processes to finish within their combined 60-second and 30-second deadlines.

Forgejo's runner guest has 18 GiB RAM and two capacity-one runners, with an
8 GiB per-job ceiling. The `check` container requests 4096 MiB with
`--memory=4096m --memory-swap=4096m`: TypeScript checking exceeded the former
2176 MiB limit. ASan and private release validation retain 2176 MiB; other jobs
retain 1536 MiB. ASan passed staging at its existing limit, so the check OOM
does not justify raising every job. Equal memory and memory-swap values disable
container swap. CPU and PID limits remain three CPUs and 256 PIDs per job.

The separate `Linux qualification` workflow (`.forgejo/workflows/linux-qualification.yml`)
proves the Linux x64 glibc cell on its own. It runs on staging pushes, on `ci/**`
branch pushes (the way to try a workflow or runner change without touching `dev`,
`staging` or `master`) and on manual dispatch. `native-addon` builds the
`linux-x64-gnu` addon under the authenticated GNU producer closure, runs the CI,
tier, stage-receipt, GNU producer and GLIBC contract tests, verifies provenance and
uploads the addon. `linux-fixtures` runs the Linux-only cleanup and process-boundary
fixtures against that addon: the cleanup fixtures as the unprivileged `sytui` account
and `process-boundary.test.ts` again with mount and cgroup delegation on
`homelab-isolation`. `scripts/linux-fixture-receipt.mjs` fails the job when any named
Linux fixture is skipped, missing, or failed, because Vitest reports a skipped
platform-gated fixture as success. `kitty-xvfb` installs Xvfb, software OpenGL and
ImageMagick with `apt-get` as root, installs a pinned, checksummed Kitty release,
and runs `scripts/qualification/physical-receipt.mjs --terminal kitty --require-pass`
under `xvfb-run` as `sytui`. The receipt names the Kitty version, host, route and
commit and is retained as the `sytui-kitty-xvfb-receipt` artifact. All three jobs
keep the 1536 MiB, three-CPU, 256-PID limits.

Superseded Forgejo push and pull-request runs targeting `dev` or `staging` are
cancelled. Master-target runs and manual dispatches are not cancelled. Separate
event groups prevent later pushes from cancelling an admitted manual run. Pull-request
concurrency groups retain the base branch so retargeting cannot cancel qualification
for a different target. The local Act full-check opt-in remains unchanged.

Staging pushes retain heavy qualification. A same-repository staging-to-master PR
may reuse only check, docs, Unicode, Rust, conformance and sanitizer proof from one
successful staging-push run at its exact checked-out head. The trusted inline router
requires the current master base to be an ancestor of that head, an unchanged
workflow blob relative to master, and a still-current PR base/head identity. It does
not use the post-merge `merge_commit_sha` field or assume a synthetic merge checkout.

Every reused concrete job, including both Unicode cells, needs a generated,
recognized successful completion status bound to that exact run. Forgejo's skipped
jobs can report status success, so skipped, missing, user-created, unfamiliar or
ambiguous completion records never authorize reuse. Unknown API formats or localized
completion descriptions conservatively retain full qualification. API reads use the
existing job token and permissions, at most nine same-origin requests, 1.5 seconds
and one MiB per response, with no redirects or retries. Native artifacts, aggregate
and runtime checks, and production/private-release holds are never replaced by this
proof. A changed workflow first needs compatible master and staging revisions.

Each Node/Bun runtime cell runs serial host, examples and authority partitions,
with the existing per-job limits and the same verified native/package inputs.
The `cross-platform-runtime` aggregate requires matrix success and all twelve
completed stage receipts from the six partition artifacts. Missing, skipped,
failed or incomplete proof cannot satisfy that runtime qualification status.

Main, Rust and runtime jobs attempt to retain `sytui-stage-*` artifacts even
when a qualification command fails. These contain fsynced stage start/end
records, elapsed time, exit/signal outcomes and bounded numeric cgroup memory
counters, or explicit `unavailable` values. A start without an end is incomplete,
not passing. Receipts exclude command arguments, environment, paths and raw
output; use normal job logs for command output. Receipt collection does not
replace the command's failure status or prove delivery after runner interruption.

Generic source scanning advances through ordered literal spans rather than
searching the whole literal list at each source position. Candidate limits still
retain the admitted prefix and diagnostics; a partial scan is not a complete SDK
style inventory.

Repository builds use the `sdk-style-v1` production profile in
`style-bundle.config.json`. Ancestor-directory aliases preserve this profile;
final-component symlink roots retain Rust's existing rejection. Other roots do
not inherit this policy merely by containing a config file. Rust admits whole
style candidates before retaining
them; bounded ordinary non-style rejection counts remain distinct from lexical,
resource and publication failures. Incomplete selected scans cannot become
bundles. Constructor occurrences, including duplicates, remain in the reporting
0.3 manifest and source map; that internal revision is not the product version.
Explicit source/config overrides retain generic discovery unless they select a
profile. Qualify the actual production build and decode, not just a successful
scan or an injected test fixture.

Native background class lowering preserves transparent/no-paint, terminal-default
paint and opaque RGB as distinct values. Inline backgrounds still override
classes; removing an override restores the class background. This does not add
partial-alpha blending or change the legacy `inherit` marker.

Style compiler builds normalize their actual workspace root to `/sytui` while
preserving explicit Cargo flag precedence and tokenization. If implicit Cargo
configuration or build/target flags may apply, the child retains the original
flag handling instead; that configured lane is not claimed root-reproducible.
Clean default Darwin builds also make linker object-file locators relative to
the workspace root. This preserves UUIDs, signatures and debug records while
allowing full compiler and style-output byte equality across separate default
Cargo targets. Explicit flags or configured targets/linkers retain their prior
handling. External target paths remain separate inputs and must match when
comparing builds. None of this changes authenticated native producer policy.

Forgejo sets `SYTUI_CI_RUST_DEV_LIMITS=1` for non-artifact Rust development
builds: the style scanner (including the Tailwind migration fixture tests),
protocol checks, Rust checks, native test helper, conformance C ABI library,
and ASan corpus. These use one Cargo job, disable
incremental compilation, and set dev/test debuginfo to 0 and codegen units to 16.
Other values (including unset) retain local defaults. Direct development Cargo
commands can use `node scripts/cargo-dev.mjs <cargo arguments>`.
The wrapper preserves Rust flags, including sanitizer flags, and does not change
release profile settings. Authenticated native package producers do not use
these overrides; their build identity and provenance policy remain unchanged.
The native test helper records its selected Cargo resource settings in its
provenance sidecar.

The pinned-nightly AddressSanitizer job selects `--profile asan`: optimization
level 1, non-incremental builds with no debuginfo and four codegen units. Its Rust
flags serialize the LLVM backend, omit LLVM value names, and outline every ASan
access check into a runtime call rather than expanding it inline. Together these
reduce compiler peak memory at the cost of instrumentation call overhead, without
removing sanitizer checks, overflow checks, or debug assertions inherited from
the development profile. The nightly-only flags stay in the sanitizer job;
stable development and authenticated release builds do not use them.
Doctests receive the sanitizer flags through `RUSTDOCFLAGS` so they link the
sanitizer runtime when using the instrumented standard library.
The sanitizer step alone sets `LSAN_OPTIONS` to `.forgejo/lsan.supp`, suppressing
leak stacks through `libpython3.12.so` while keeping leak detection enabled.
The embedded PyO3 tests initialize one process-wide interpreter without finalizing
it. PyO3's `Python::initialize()` does not arrange finalization; its unsafe
`with_embedded_python_interpreter` alternative permits only one invocation per
process, forbids later Python calls, and is not thread-safe, so it cannot wrap
individual tests in the shared parallel Rust harness.
The Linux report contained 561 allocation stacks (2,571,913 bytes in 2,357
allocations), all with their first caller after the allocator inside CPython.
Some stacks also contain Python standard-library extensions and unsymbolized
executable caller frames; none starts in a SyTUI allocator path.
This suppression does not disable ASan errors or leaks on Rust-only stacks, but
can hide leaked Python objects, including references retained by bindings.
Revisit it when changing the embedded interpreter lifecycle or CI Python version.
Four codegen units had the lowest peak RSS in a local Darwin ARM64 comparison
of 4/8/16/32 units when building the all-feature engine library and instrumented
standard library with the pinned nightly. The Linux staging corpus passed under
its 2176 MiB job limit; local compiler RSS alone is not a Linux
container-memory guarantee.

Prepared-output fingerprints select the native artifact from the built
`dist/native/manifest.json`, not the package's generic artifact template. The
selected file must remain within that package's `dist/native` output directory.

Native artifact workflow checks select the expected filename from the cell in
`packages/sytui-host-node/native-artifacts.json`, the same contract used by
release tooling. Only Darwin ARM64 ships the generic compatibility addon and its
top-level provenance attestation.

The conformance exit-policy integration tests require the real Python wheel in
the active Python environment, alongside the built Node addon and Go C ABI
library. They exercise Rust commit receipts, snapshots, and record-count limits;
a Python session stub cannot substitute for those observations.

The Linux conformance runner requires an enforced network sandbox. It probes
`bwrap --unshare-net` first, then `unshare --net`; macOS uses `sandbox-exec`.
There is no unsandboxed CI fallback. The `unshare --net` route requires
`CAP_SYS_ADMIN` in the current user namespace. Forgejo conformance requests
container root; the isolation runner must supply the capability. Adding a
capability to a non-root image user alone does not give its executed processes
an effective capability.

Conformance builds run through `setpriv` as the image's `sytui` account, with
privilege escalation disabled. Toolchain provenance resolves the account's
home from the user database, not `HOME` or `RUSTUP_HOME`; setting those variables
alone does not let container root use the preinstalled toolchain. The build
step transfers workspace and Cargo cache ownership before dropping privileges.
The sandboxed corpus retains root's namespace capability.

The packed extension-host consumer requires more than network isolation. Its
probe uses `/usr/bin/unshare` with user (root mapping), mount, PID, network, IPC,
and cgroup namespaces, then bind mounts, tmpfs, procfs and `pivot_root`. It tests
both authority denial and namespace separation. `bwrap`, `prlimit`, and a V8 heap
limit are not substitutes for this boundary or its resident-memory accounting.
The memory probe creates a child of `/sys/fs/cgroup`, writes and reads back
`memory.max`, reads `memory.current`, and requires `cgroup.kill`. Consequently,
a read-only cgroup mount or a writable hierarchy without delegated memory
controllers still fails closed.

Conformance and runtime select the dedicated `homelab-isolation` runner label.
Forgejo Runner 13.2.0's
[`mergeJobOptions`](https://code.forgejo.org/forgejo/runner/src/tag/v13.2.0/act/container/docker/run.go#L436)
only admits selected workflow container options. It accepts `--user`,
`--memory`, and `--memory-swap`, but silently ignores `--cap-add`,
`--security-opt`, `--cgroupns`, `--cpus`, and `--pids-limit`. The ignored options
must be set by the runner owner, not by adding more flags to `ci.yml`. Missing
mount authority cannot be fixed by a different mount point or a workflow seccomp
option.

Before enabling these jobs, the owner must register an isolation-only runner
with label `homelab-isolation` (Docker backend, using the pinned CI image) and
the following runner configuration. Do not add this label or these privileges
to the ordinary `homelab` runner:

```yaml
container:
  privileged: false
  options: "--cpus=3 --memory=1536m --memory-swap=1536m --pids-limit=256 --cap-add=SYS_ADMIN --security-opt=apparmor=unconfined --cgroupns=private --security-opt=no-new-privileges:true --security-opt=seccomp=/etc/docker/seccomp/sytui-isolation.json"
  valid_volumes: []
  docker_host: "-"
```

Keep each runner's capacity at one within the existing two-runner host resource
admission; creating a label is not permission to increase aggregate concurrency
or the 8 GiB per-job ceiling. Preserve the existing runner deadline ceiling.
No runner configuration is changed by CI.

Docker's capability-aware default seccomp profile admits namespace/mount
syscalls with `SYS_ADMIN`, but not `pivot_root`. Before applying this
configuration, the owner must provision `/etc/docker/seccomp/sytui-isolation.json`
from the Docker-version-matched default profile, retaining every existing rule
and adding only:

```json
{
  "names": ["pivot_root"],
  "action": "SCMP_ACT_ALLOW",
  "includes": { "caps": ["CAP_SYS_ADMIN"] }
}
```

This is an additional syscall entry, not a complete replacement profile.
The minimal additional runner option is
`--security-opt=seccomp=/etc/docker/seccomp/sytui-isolation.json`.
Do not add `seccomp=unconfined`, `systempaths=unconfined`, privileged containers,
a host cgroup namespace, or a writable host cgroup bind. Verify the applied job
`HostConfig.CapAdd`, `SecurityOpt`, `CgroupnsMode`, memory/swap, CPU and PID limits
with a targeted container inspect, never a full inspect that prints environment
secrets. See the [upstream default profile](https://github.com/moby/profiles/blob/main/seccomp/default.json).

For the final packed isolation-consumer step, the workflow creates a private
mount namespace and remounts only that namespace's cgroup v2 view writable.
Within that namespace it also overlays `/proc` with a fresh
`nosuid,nodev,noexec` proc mount. Docker's inherited masked proc submounts would
otherwise prevent the nested user namespace from mounting its own proc view.
The trusted CI view must permit writes to `uid_map` and `gid_map` for namespace
creation; Component proc mounts are read-only. No host proc bind is used.
Both private views disappear on step exit.
It drains job processes into a supervisor leaf, re-reading `cgroup.procs` for
concurrent forks and ignoring only ESRCH for exited PIDs, before enabling
`+memory` on the empty parent. Component cgroups remain subject to ancestor job
memory/PID limits. Cleanup disables the controller before moving processes back
to Docker's leaf and removing the empty supervisor. Migration or controller
cleanup failures fail the step. A busy read-only remount does not change the
consumer result: the private mount view is discarded on exit and subsequent
steps retain Docker's original read-only mount. No lazy/forced unmount is used.
The runner kernel must permit user namespaces
(`kernel.unprivileged_userns_clone=1` where present and
`user.max_user_namespaces>0`) and expose cgroup v2 memory delegation with
`nsdelegate`, protecting the job's ancestor resource limits.

Linux Component admission checks the following prerequisites, failing closed:

- A private, identity-checked Node 22-24 image with working permission mode,
  filesystem-read and child-process flags, and experimental VM modules. Linux
  requires the native sealed-executable helper, executable memfd support and
  write/grow/shrink/seal seals; Bun additionally requires a host-supplied
  canonical Node path and matching SHA-256. Private runtime ownership and lease
  setup must succeed.
- A cgroup v2 root at `/sys/fs/cgroup` advertising `memory`, with permission to
  create and remove child cgroups, configure and read back a 64 MiB `memory.max`,
  read numeric `memory.current`, and access `cgroup.kill`. When present,
  `memory.swap.max`, `memory.oom.group`, `pids.max`, `cgroup.max.depth` and
  `cgroup.max.descendants` must be writable. `cpu` and `pids` delegation are not
  mandatory; ancestor job limits still apply.
- User/root mapping, mount, PID, network, IPC and cgroup namespaces, including
  fork and kill-child support. Private mounts must support recursive-private
  propagation, tmpfs, read-only file bind mounts, a fresh read-only proc mount with
  `hidepid=2`, pivot-root and detachment of the old root. `/dev/null` and
  `/dev/urandom` must be bind-mountable.
- `/usr/bin/unshare`, `/bin/sh`, `/bin/mkdir`, `/usr/bin/ldd`,
  `/usr/bin/ln`, `/usr/bin/mktemp`, `/usr/bin/mount`, `/usr/bin/umount`,
  `/usr/bin/rmdir`, `/usr/sbin/pivot_root`, and the runtime's dynamic libraries.
  The shell must accept a 1024 KiB stack rlimit. Probes must complete within
  their deadlines.
- Behavioral proof that host files, cgroup access, TCP, Unix sockets and host
  process signaling are denied; the namespace init must be PID 1 and able to
  launch another isolated Node process. The Node image identity is rechecked.

Admission does not separately probe `prctl`, `no_new_privs`, seccomp or pidfds.
Those are not additional product prerequisites; the container policy must still
permit the namespace, mount and sealed-image operations above. Denial remedies
and packed-consumer assertions report a bounded prerequisite diagnostic, never
raw subprocess stderr or host exception text.

Staging must verify both isolation probes and post-job cleanup after the owner
provisions the narrowly extended seccomp profile. Without it, admission remains
denied at `pivot_root`, even after cgroup cleanup and proc mounting succeed.
Other jobs retain their default capabilities and security profiles.
The hosted GitHub mirror uses native runners, not these container admissions.
See [unshare(2)](https://man7.org/linux/man-pages/man2/unshare.2.html),
[Docker seccomp](https://docs.docker.com/engine/security/seccomp/), and
[cgroup v2 delegation](https://docs.kernel.org/admin-guide/cgroup-v2.html#delegation).

Runtime smoke jobs share one deadline across all packed consumers. When
diagnosing a deadline at the PTY step, compare its start time with the job
deadline before treating it as a child-process hang. Packed consumers recheck
closure inventories, archive digests, metadata and source identity on every read.
Within a process, archive listings and successful removal-policy scans are cached
by archive SHA-256 (and package name for removal policy). Plain ustar text members
are read together in memory after tar validates the listing; extended archives
retain tar's member-reading behavior. No cache survives the process or bypasses
descriptor identity checks. A job deadline alone does not identify a stalled PTY
operation.

## Ownership before implementation

Read the [architecture guide](docs/architecture.md) before choosing a write
scope. TypeScript owns components, TSX reconciliation, source state, and
application actions. The Rust native crates own the retained tree, layout,
text/cells, frame rendering, terminal lifecycle, and input parsing.
`sytui-protocol` owns encoded mutation and event values and spec revisions. The
private Node-API/session ABI and its TypeScript adaptation, including commit
witnesses, input provenance, framed output, queue counts, and wake/drain
coordination, are jointly owned by `sytui-napi` and `@sytui/host-node`; the Node
host adapts process streams and writes physical output.

- Keep public behavior in the package that owns its contract.
- Keep the facade independent from private native and terminal-host details.
- Keep native retained, layout, text, and frame-rendering behavior in the
  owning Rust crate.
- Declare package dependencies in the package that imports them.
- Keep native terminal operations inside `sytui-terminal` and Node process-stream integration in its host package.
- Add deterministic tests for changed behavior.
- Do not require credentials, network access, or generated user state in tests.
- Keep scripts reusable and tied to a package command or CI check.
- Preserve the separate MIT grants and inherited attribution in `LICENSE` and
  `THIRD-PARTY-NOTICES`.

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
`node scripts/cargo-dev.mjs test -p sytui-engine --lib regenerate_catalog_artifacts -- --ignored`,
then run `node scripts/generate-python-style-schema.mjs --write`. The writer
reuses the manifest conformance serializers; historical manifests stay unchanged.

Regenerate native authoring palette, variant-order and breakpoint data with
`node scripts/generate-native-authoring-data.mjs --write` after changing their
first-party source tables. `npm run native:authoring-data:check`, also included in
`npm run check`, verifies byte freshness without network access.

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
resident accounting remain separate requirements. Run the spec package's
`style-source:check` (also included in `protocol:check`) for generated freshness and
`style-source:update` after an intentional versioned manifest change.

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
transport. Node's wire codec carries the new records. Go/Python component
builders retain their existing route and reject original-source operations;
this is not cross-language raw-authoring convenience parity.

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

Use the package-local scripts for focused validation:

```sh
npm --workspace=@sytui/core run test
npm --workspace=sytui run pack:check
npm --workspace=@sytui/ui run build
npm --workspace=@sytui/host-node run runtime:smoke:node
```

For Rust or native-host changes, Cargo uses the pinned toolchain from
`rust-toolchain.toml` and resolves the locked dependency graph from its
configured registry. Keep `Cargo.lock` unchanged unless the dependency change
requires an intentional update, and use `--locked` for validation:

```sh
npm run check:rust
```

This command runs the workspace format, check, Clippy, tests, and locked
metadata checks. It may access the Cargo registry; native development does not
require a checked-in dependency source tree.

The native session mouse-write failure test pauses the physical writer, captures
its successful mode transitions, then closes every PTY master before releasing
the writer. This produces a real slave write failure on Linux and macOS.
Filling a nonblocking PTY until `WouldBlock` is not a stable failure injection:
kernel buffering can make room for the next small write without a master read.

The complete gate is the final authority:

```sh
npm run check
```

## Examples and authoring

Examples are independent consumers. When changing a public entry point, run at
least one packed-consumer check and one representative example. Public
application authoring uses the first-party TSX runtime; no external framework
peer dependency is required.

For docs-only scratch apps, build the checkout once and materialize the exact
public package closure into a caller-owned temporary directory:

```sh
BUNDLE_DIR="$(mktemp -d)/sytui-packages"
npm run build
npm run bundle:local -- "$BUNDLE_DIR"
```

The bundle command only packs already-built outputs, runs an offline Node 22
consumer smoke, and never writes archives or generated files into the
checkout. It uses only the locked repository-source `sytui-secure-publish` helper,
reports the retained staging path for explicit cleanup, and fails closed when
either the helper or host package's verified native artifact is unavailable.
Terminated commands distinguish exit codes from signals and retain child PID,
status and signal in the error cause. Concurrent publication fixtures wait for
all child outcomes before removing shared roots, including after a failure.

## Worktree and handoff flow

Use the existing checkout for nonconflicting work. Create a separate worktree
when concurrent changes need isolation. Do not reset, clean, or overwrite
another contributor's work.

```sh
git status --short --branch
git worktree add -b work/<topic> ../sytui-<topic> dev
cd ../sytui-<topic>
```

Keep one owner per write scope. Make a focused change and preserve meaningful
behavioral tests. Run affected checks during development and the required
combined gates at integration. Reuse passing evidence only while its inputs
remain unchanged. Commit only owned files when authorized; do not push or
publish from a task worktree.

The required TypeScript/package and Rust gates are:

```sh
npm run check && npm run check:rust
```
