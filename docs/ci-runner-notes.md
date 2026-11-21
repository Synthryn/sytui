# CI and runner notes

How the Forgejo workflows and runners are set up, and the checks they rely on.

## Host-local cleanup

Cleanup tests must account for the durable journal slots and lock left in an
otherwise reclaimed runtime root. Linux procfd paths name retained descriptors;
keep their identity checks instead of reopening those links with `O_NOFOLLOW`.
Same-root concurrent hosts can receive `SYTUI_PRIVATE_RUNTIME_CLEANUP_BUSY` and
must retry admission after the active transaction exits. Persistent retained
residue is not retryable admission.
The runtime setup teardown test allows its bounded child Vitest and Python
processes to finish within their combined 60-second and 30-second deadlines.

Forgejo's runner guest has 18 GiB RAM and two capacity-one runners, with an
8 GiB per-job ceiling. The `check`, `pty`, `rust`, `light` and private release validation containers request 4096 MiB with
`--memory=4096m --memory-swap=4096m`: TypeScript checking peaks near 2.3 GiB and
was killed under the former 2176 MiB and 1536 MiB limits. The blocking ASan job requests 6144 MiB: its profile builds at
`opt-level = 1`, which peaks near 5 GiB, while `opt-level = 0` test binaries need more than 8 GiB to link. Native artifact builds retain 2176 MiB; other jobs
retain 1536 MiB, so the check OOM does not justify raising every job. Equal memory and memory-swap values disable
container swap. CPU and PID limits remain three CPUs and 256 PIDs per job.

A job container's first process is `tail -f /dev/null`, and the runner honours neither
`--init` nor any other process option, so nothing reaps orphans. A vitest worker is killed once its file ends,
and the compiler server, `sh` helper or esbuild service it started becomes an orphan; when that exits it stays a
zombie. Zombies are absent from `cgroup.procs` and `cgroup.threads` but count in `pids.current`: a full
`check` run piled up about 100 and stalled `spawn`/thread creation with `EAGAIN` near the 256 limit.
`scripts/ci/subreaper.py` makes the gate's own process the adopter, so `ci-check-unprivileged.mjs` runs every
command beneath it. Diagnose a PID exhaustion by comparing `pids.current` with the thread count in `cgroup.threads`.

The `kitty-xvfb` job of `ci.yml` (staging only, on the isolation runner for the root that
`apt-get` needs) installs Xvfb, software OpenGL and ImageMagick, installs a pinned,
checksummed Kitty release, and runs `qualification/physical-receipt.mjs --terminal kitty
--require-pass` under `xvfb-run` as `sytui`. It downloads the addon from `native-artifacts`.
The receipt names the Kitty version, host, route and commit and is retained as the
`sytui-kitty-xvfb-receipt` artifact. It keeps the 1536 MiB, three-CPU, 256-PID limits. The former
separate `Linux qualification` workflow is gone: its addon build duplicated `native-artifacts`
(same producer, same artifact name), and the contract tests it ran are part of `test:release`
inside `check` and of the native job's own producer and GLIBC step.

Superseded Forgejo push and pull-request runs targeting `dev` or `staging` are
cancelled. Master-target runs and manual dispatches are not cancelled. Separate
event groups prevent later pushes from cancelling an admitted manual run. Pull-request
concurrency groups retain the base branch so retargeting cannot cancel qualification
for a different target. The local Act full-check opt-in remains unchanged.

Staging pushes retain heavy qualification. A same-repository staging-to-master PR
may reuse only check, pty, documentation/Unicode/dependency-policy, Rust and sanitizer proof from one
successful staging-push run at its exact checked-out head. The trusted inline router
requires the current master base to be an ancestor of that head, an unchanged
workflow blob relative to master, and a still-current PR base/head identity. It does
not use the post-merge `merge_commit_sha` field or assume a synthetic merge checkout.

Every reused concrete job needs a generated,
recognized successful completion status bound to that exact run. Forgejo's skipped
jobs can report status success, so skipped, missing, user-created, unfamiliar or
ambiguous completion records never authorize reuse. Unknown API formats or localized
completion descriptions conservatively retain full qualification. API reads use the
existing job token and permissions, at most nine same-origin requests, 1.5 seconds
and one MiB per response, with no redirects or retries. Native artifacts, aggregate
and runtime checks, and production/private-release holds are never replaced by this
proof. A changed workflow first needs compatible master and staging revisions.

Each Node/Bun runtime cell is one job that runs the host, slice, showcase and authority
stages in turn, with the existing per-job limits and the same verified native/package inputs.
The `cross-platform-runtime` aggregate requires matrix success and all eight
completed stage receipts from the two runtime artifacts (`sytui-stage-runtime-<cell>-<runtime>`,
four stages each). Missing, skipped, failed or incomplete proof cannot satisfy that runtime
qualification status.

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
partial-alpha blending.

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
protocol checks, Rust checks, native test helper,
and ASan corpus. These use one Cargo job, disable
incremental compilation, and set dev/test debuginfo to 0 and codegen units to 16.
Other values (including unset) retain local defaults. Direct development Cargo
commands can use `node scripts/build/cargo-dev.mjs <cargo arguments>`.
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
Four codegen units had the lowest peak RSS in a local Darwin ARM64 comparison
of 4/8/16/32 units when building the all-feature engine library and instrumented
standard library with the pinned nightly. The Linux staging corpus passed under
its 2176 MiB job limit; local compiler RSS alone is not a Linux
container-memory guarantee.

Prepared-output fingerprints select the native artifact from the built
`dist/native/manifest.json`, not the package's generic artifact template. The
selected file must remain within that package's `dist/native` output directory.

Native artifact workflow checks select the expected filename from the cell in
`packages/sytui/native-artifacts.json`, the same contract used by
release tooling. Only Darwin ARM64 ships the generic compatibility addon and its
top-level provenance attestation.

Runtime partitions select the dedicated `homelab-isolation` runner label.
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
Within a process, archive listings are cached
by archive SHA-256. Plain ustar text members
are read together in memory after tar validates the listing; extended archives
retain tar's member-reading behavior. No cache survives the process or bypasses
descriptor identity checks. A job deadline alone does not identify a stalled PTY
operation.

## Build reuse and job layout

`actions/cache` does nothing on these runners: every job logs "Cache action is only supported on
GHES" and starts cold, and `valid_volumes` is empty, so a persistent target volume is not
available. Jobs therefore share work through artifacts only.

- The `native-artifacts` job builds the `linux-x64-gnu` addon once. `check` and `pty` need it,
  download `sytui-native-linux-x64-gnu` into `packages/sytui/dist/native` and run with
  `SYTUI_NATIVE_PREBUILT=1`: `build-native.mjs` then verifies the downloaded attestation against
  the checked-out source tree (the same check as `native-provenance.mjs --verify-cell`) instead of
  compiling. A missing or stale artifact fails the build. Each of the three release builds cost
  about 3m50s of cargo (4m35s with install); the pty job went from 13m07s to about 9m (measured in
  the CI image, 535 s for the pty step).
- The `rust` job runs `ci-stage-receipt.mjs rust`: fmt, clippy and the tests (staging and master do
  not run `light`; on `dev` the `light` job proves fmt and clippy). `check-rust.mjs` runs test binaries with `--workspace` so Cargo
  keeps one feature resolution; `--package` per binary rebuilt every dependency and re-ran the
  engine build script about 100 times. Measured in the CI image (1536 MiB): 309 s and 3.6 GB
  target (was 9m50s and 7.8 GB). CI dev profiles also set `strip = "symbols"` (about 140
  integration test binaries are linked statically).
- The `perf` job was removed from `ci.yml`: it failed every run on Linux (RSS and idle CPU read
  `n/a`) and took 17 minutes. The nightly `Perf` workflow keeps the budgets.
- `native-artifacts` has the single compile; `check`, `pty`, the package candidate and the
  Kitty job wait on it through the artifact.

## Staging job graph and timing

The homelab runner has two slots; `homelab-isolation` (runtime jobs, Kitty) is a third, separate
runner. Forgejo starts waiting jobs oldest first, and a job that was blocked by `needs` becomes
"waiting" only when its needs finish, so it queues behind every job that was waiting since the run
began. The order of the jobs in `ci.yml` is therefore the schedule, and `check-tiers.test.mjs`
pins it: `native-artifacts` and `rust-sanitizer` (waiting from the start) take both slots; when
the native build ends `check`, the package candidate (it unblocks the runtime jobs), `pty` and
`docs` take its slot in that order; they download the prebuilt addon and compile no Rust. `rust`
waits for the sanitizer as well (`always()`, so a sanitizer failure still shows its result; it is
skipped only if the native build failed), so the sanitizer never shares the host's disk with
another Rust workspace. Staging run 4004 died with "No space left on device", but the cause was a
container orphaned by a runner restart that still held a 7.8 GB workspace; with it removed `/` had
12 GB free.

Measured on staging at 740e230b3 (about 44 minutes wall; start-to-end minutes per job):

| Job                                                      | Minutes |
| -------------------------------------------------------- | ------- |
| light (also again for the `dev` push of the same commit) | 4.2     |
| Linux x64 glibc native addon and producer contract       | 5.5     |
| Kitty under Xvfb                                         | 1.0     |
| Unicode 17 (two Node versions)                           | 0.7     |
| Documentation                                            | 0.4     |
| rust                                                     | 5.5     |
| Rust AddressSanitizer                                    | 15.3    |
| Native artifact                                          | 5.1     |
| dependency-policy (builds cargo-deny and cargo-machete)  | 2.4     |
| pty                                                      | 9.6     |
| check                                                    | 15.7    |
| Linux package candidate                                  | 0.8     |
| Runtime x6 (3.3, 3.2, 1.0, 0.9, 1.1, 1.0)                | 10.5    |

That is about 77 minutes of work. The job graph now is:

| Job                                          | Slot      | Expected minutes                               | Starts after |
| -------------------------------------------- | --------- | ---------------------------------------------- | ------------ |
| Native artifact                              | homelab   | 5.1                                            | start        |
| Rust AddressSanitizer                        | homelab   | 15.3                                           | start        |
| Linux package candidate                      | homelab   | 0.8                                            | native       |
| Documentation, Unicode and dependency policy | homelab   | 2                                              | native       |
| check                                        | homelab   | 15.7                                           | sanitizer    |
| pty                                          | homelab   | 9.6 (less with the concurrent terminal suites) | sanitizer    |
| rust (fmt, clippy, tests)                    | homelab   | 7.5                                            | sanitizer    |
| Kitty under Xvfb                             | isolation | 1.0                                            | native       |
| Runtime (node), Runtime (bun)                | isolation | 4.2 each                                       | candidate    |
| Runtime qualification                        | homelab   | 0.1                                            | runtime jobs |

About 63 minutes of work. Expected critical path (estimate, not yet measured): the sanitizer
runs 15 minutes on slot one while slot two runs native (5), the candidate and docs (3) and then
idles; at minute 15 `check` takes one slot (15.7) and `pty` then `rust` the other (17), so the run
ends at about 32 minutes. Runtime jobs follow the candidate on the isolation runner (done by about
minute 12). The Rust, runtime and
documentation durations are estimates from the separate jobs they replace.

What was merged or removed, and what still covers it:

- `light` on staging and master: `check` runs the same checks (`check:serial` includes
  dependencies, protocol, typecheck, lint, the Rust line cap, suppressions, TODO, comment and Rust
  doc scans, format, and `test:release`, which holds the tier and CI contract tests); fmt and clippy
  moved into `rust`. `dev` still runs only `light`.
- Linux qualification `native-addon`: duplicate of `native-artifacts` (same build, same artifact);
  its producer and GLIBC tests also run in `native-artifacts`, and the CI contract tests run in
  `check` through `test:release`.
- Two Unicode cells and Documentation: one job (`docs`). Unicode on the first Node version also
  runs in `check`; the second Node version stays.
- `dependency-policy`: a step of `docs`, now installing checksummed release binaries of
  cargo-deny and cargo-machete instead of compiling them (about 12 seconds against 2.4 minutes;
  verified in the CI image). The staging proof now covers it as part of the `docs` job.
- Six runtime partition jobs: two runtime jobs. The aggregate reads one receipt artifact per
  runtime.
- Not removed: `rust` (it runs `sytui-napi` tests, which the sanitizer excludes, and the tests
  without instrumentation), `pty` (terminal suites), and the Kitty receipt (nothing else drives a
  real Kitty).

## Local gate wall time

`pnpm run check` (a graph of 125 steps, including the Rust gate) replaces the sequence
`pnpm run check` then `pnpm run check:rust`. Measured on a 10-core M1 Pro with a warm Cargo cache:
about 295 s, against 528 s for the node steps plus 119 s for `check:rust` before (cold native
build 245 s, a no-op `pnpm run build` 18 s). Where the time went:

- The scheduler's CPU accounting, not the machine, was the limit: the gate used about 3.7 cores
  of 10 on average. Terminal suites held three slots per lane and starved Vitest; they now hold
  one slot each in three lanes, and a task that does not fit yet reserves CPU (backfill).
- `scenarios` (156 s), `modal-overlay` (47 s) and the showcase `pty-smoke` (52 s) were one
  terminal at a time; they run three tests at once on their own terminals (64 s, 14 s, 16 s).
  `modal-overlay` also runs each distinct page state once instead of up to four times.
- The Rust test binaries are about 140 cargo invocations, mostly start-up; three shards run
  them side by side. Tests that start their own package's executable stay in one shard, because
  a concurrent `cargo test` re-links that executable and the identity check fails.
- Not parallel on purpose: `pty-hostile` (concurrent runs hung), Vitest (CPU-bound, already four
  workers) and the packed external-consumer steps (they need a clean, committed tree and a build
  of the current revision).
