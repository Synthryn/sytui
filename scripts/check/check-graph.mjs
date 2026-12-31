import { globSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { PREPARED_OUTPUTS_ENV } from "./prepared-output.mjs";
import { eachScriptNames } from "./run-each-script.mjs";
import { readWorkspacePatterns } from "./workspace-patterns.mjs";

// Builds the parallel check graph from `check:serial` in package.json, so both runners enforce the
// same commands.
//
// - `a && b` chains split into independent tasks. The only ordering barrier inside a chain is
//   `pnpm run build`: packages compile into dist before their tests and pack checks read it.
// - `pnpm run <script>` (also with `--filter=<name>` or `-r --if-present`) expands recursively.
// - `run-each-script.mjs a b c` expands to the scripts it names.
// - `node --test a b c` becomes one task per file; `--test-concurrency=1` files share a lock.
// - The root build becomes build:typescript and build:native side by side, then output recording.

const NATIVE_CARGO_JOBS_MAX = 4;
const COMPOUND_SHELL = /\|\||[;|`]|\$\(/u;
const PREPARED_RUNNER = /^node (?:\.\.\/)*scripts\/check\/run-prepared-package-tests\.mjs$/u;
const NODE_TEST = /^node --test((?: --\S+)*) (\S.*)$/u;
// Pseudo-terminal suites assert on wall-clock readiness, which limits how many can overlap.
export const PTY_LANES = 3;
export const LOCK_PERMITS = Object.freeze({ pty: PTY_LANES });
const PTY_TEST = /pty/iu;
// Steps that run cargo against the shared target directory. Cargo serialises them on its
// build-directory lock, so a step that waits there burns its own wall-clock timeout.
const CARGO_STEP =
  /build-native\.mjs|check-protocol-spec\.mjs|local-package-bundle\.test\.mjs|check-rust\.mjs --(?:static|build)/u;
const RUST_CARGO_JOBS_MAX = 3;
const RUST_COMPILE = /check-rust\.mjs --(?:static|build)/u;
const RUST_RUN = /check-rust\.mjs --run/u;
const RUST_TEST_SHARDS = 3;
const PACKED_INSTALL_TEST = /starter-import\.test\.mjs/u;
const TEST_FILE = /\.test\.m?[jt]s$/u;
const VITEST = /(?:^|\s)vitest run\b/u;

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function splitChain(script) {
  if (COMPOUND_SHELL.test(script)) return [script.trim()];
  return script
    .split(" && ")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function discoverWorkspaces(root) {
  const directories = globSync(
    readWorkspacePatterns(root).map((workspace) => `${workspace}/package.json`),
    { cwd: root },
  )
    .map((path) => dirname(path))
    .toSorted();
  return directories.map((rel) => ({
    rel,
    dir: join(root, rel),
    manifest: readJson(join(root, rel, "package.json")),
  }));
}

function classify(command, { vitestWorkers, nativeJobs, rustJobs, cpus }) {
  if (/build-native\.mjs/u.test(command)) return { cpu: nativeJobs, memoryMb: 3000 };
  if (RUST_COMPILE.test(command)) return { cpu: rustJobs, memoryMb: 3000 };
  if (RUST_RUN.test(command)) return { cpu: 1, memoryMb: 1000 };
  if (VITEST.test(command)) {
    return { cpu: vitestWorkers, workers: vitestWorkers, memoryMb: 1500 };
  }
  if (/(?:^|\s)tsc\b|build:typescript/u.test(command)) {
    return { cpu: 2, memoryMb: 1500 };
  }
  // Packs and installs real archives under per-phase timeouts, so it takes the whole machine.
  if (PACKED_INSTALL_TEST.test(command)) return { cpu: cpus, memoryMb: 1000 };
  if (/pack-check|packed-install|packaged-closure/u.test(command))
    return { cpu: 2, memoryMb: 1000 };
  // Terminal suites mostly wait on the app under test, so a lane costs one CPU slot.
  if (PTY_TEST.test(command)) return { cpu: 1, memoryMb: 600 };
  if (/--test-concurrency=1/u.test(command)) return { cpu: 2, memoryMb: 600 };
  return { cpu: 1, memoryMb: 400 };
}

class Graph {
  constructor(root, options) {
    this.root = root;
    this.options = options;
    this.workspaces = discoverWorkspaces(root);
    this.rootLocation = { rel: ".", dir: root, manifest: readJson(join(root, "package.json")) };
    this.tasks = new Map();
    this.keys = new Map();
  }

  workspaceNamed(name) {
    const found = this.workspaces.find((workspace) => workspace.manifest.name === name);
    if (found === undefined) throw new Error(`check graph: unknown workspace ${name}`);
    return found;
  }

  add(task) {
    this.tasks.set(task.id, task);
    return task.id;
  }

  leaf(location, command, { deps, env, locks: requestedLocks = [] }) {
    const key = `${location.rel}\0${command}`;
    const existing = this.keys.get(key);
    if (existing !== undefined) {
      const task = this.tasks.get(existing);
      task.deps = [...new Set([...task.deps, ...deps])];
      return existing;
    }
    let id = `${location.rel} :: ${command}`;
    for (let suffix = 2; this.tasks.has(id); suffix += 1)
      id = `${location.rel} :: ${command} #${suffix}`;
    const binPath = [
      join(location.dir, "node_modules", ".bin"),
      join(this.root, "node_modules", ".bin"),
    ];
    const taskEnv = {
      ...env,
      // `pnpm run` points this at the invoking package; pack checks resolve their target from it.
      npm_package_json: join(location.dir, "package.json"),
      PATH: [...binPath, this.options.env.PATH ?? ""].join(delimiter),
    };
    const resources = classify(command, this.options);
    if (VITEST.test(command) && this.options.env.SYTUI_VITEST_MAX_WORKERS === undefined) {
      taskEnv.SYTUI_VITEST_MAX_WORKERS = String(resources.workers);
    }
    this.keys.set(key, id);
    const locks = [...requestedLocks];
    if (PTY_TEST.test(command)) locks.push("pty");
    if (CARGO_STEP.test(command)) locks.push("cargo");
    return this.add({
      id,
      command,
      cwd: location.dir,
      env: taskEnv,
      deps: [...deps],
      locks,
      cpu: resources.cpu,
      memoryMb: resources.memoryMb,
    });
  }

  expandScript(location, name, options) {
    const script = location.manifest.scripts?.[name];
    if (typeof script !== "string") {
      throw new Error(`check graph: ${location.rel} has no script ${name}`);
    }
    const ids = [];
    let barrier = [];
    for (const segment of splitChain(script)) {
      const produced = this.expandCommand(location, segment, {
        ...options,
        deps: [...options.deps, ...barrier],
      });
      ids.push(...produced);
      if (segment === "pnpm run build") barrier = [...barrier, ...produced];
    }
    return ids;
  }

  expandCommand(location, command, options) {
    const selectedRun = /^pnpm ((?:--filter=\S+ )+)run --if-present (\S+)$/u.exec(command);
    if (selectedRun !== null) {
      return selectedRun[1]
        .trim()
        .split(/\s+/u)
        .flatMap((flag) => {
          const name = flag.slice("--filter=".length);
          const workspace = this.workspaces.find(
            (entry) => entry.manifest.name === name || entry.rel === name,
          );
          if (workspace === undefined) throw new Error(`check graph: unknown workspace ${name}`);
          return typeof workspace.manifest.scripts?.[selectedRun[2]] === "string"
            ? this.expandScript(workspace, selectedRun[2], options)
            : [];
        });
    }
    const workspaceRun = /^pnpm --filter=(\S+) run (\S+)$/u.exec(command);
    if (workspaceRun !== null) {
      return this.expandScript(this.workspaceNamed(workspaceRun[1]), workspaceRun[2], options);
    }
    const allRun = /^pnpm -r run --if-present (\S+)$/u.exec(command);
    if (allRun !== null) {
      return this.workspaces
        .filter((workspace) => typeof workspace.manifest.scripts?.[allRun[1]] === "string")
        .flatMap((workspace) => this.expandScript(workspace, allRun[1], options));
    }
    const plainRun = /^pnpm run (\S+)$/u.exec(command);
    if (plainRun !== null) return this.expandScript(location, plainRun[1], options);
    const each = eachScriptNames(command);
    if (each !== undefined) {
      return each.flatMap((name) => this.expandScript(location, name, options));
    }
    if (PREPARED_RUNNER.test(command)) return [];
    const nodeTest = NODE_TEST.exec(command);
    if (nodeTest !== null) {
      const files = nodeTest[2].split(/\s+/u);
      if (files.every((file) => TEST_FILE.test(file))) {
        const serial = /(?:^|\s)--test-concurrency=1(?:\s|$)/u.test(nodeTest[1]);
        // Terminal suites are already bounded by the shared pty lock.
        const locks = serial && !PTY_TEST.test(command) ? [`${location.rel} :: ${command}`] : [];
        return files.map((file) =>
          this.leaf(location, `node --test${nodeTest[1]} ${file}`, { ...options, locks }),
        );
      }
    }
    return [this.leaf(location, command, options)];
  }
}

const stateCommand = (action) => `node scripts/check/check-prepared.mjs ${action}`;

function nativeCommand(graph, cargoJobs) {
  const host = graph.workspaceNamed("@synthryn/sytui");
  const script = host.manifest.scripts?.["build:native"];
  if (typeof script !== "string" || !script.endsWith(" --cargo-jobs auto")) {
    throw new Error("check graph: sytui build:native must end with `--cargo-jobs auto`");
  }
  return { host, command: script.replace(/ --cargo-jobs auto$/u, ` --cargo-jobs ${cargoJobs}`) };
}

/**
 * @param {{ root: string, env?: Record<string, string | undefined>, cpus: number }} input
 */
export function buildCheckGraph({ root, env = process.env, cpus }) {
  const nativeJobs = Math.max(1, Math.min(NATIVE_CARGO_JOBS_MAX, cpus));
  const configuredWorkers = Number(env.SYTUI_VITEST_MAX_WORKERS);
  const vitestWorkers =
    Number.isInteger(configuredWorkers) && configuredWorkers > 0
      ? Math.min(configuredWorkers, 8)
      : Math.max(1, Math.min(4, cpus));
  const rustJobs = Math.max(1, Math.min(RUST_CARGO_JOBS_MAX, cpus));
  const graph = new Graph(root, { env, vitestWorkers, nativeJobs, rustJobs, cpus });
  const chain = splitChain(graph.rootLocation.manifest.scripts["check:serial"] ?? "");
  const buildAt = chain.indexOf("pnpm run build");
  const testAt = chain.indexOf("pnpm run test:prepared");
  if (buildAt < 0 || testAt <= buildAt) {
    throw new Error(
      "check graph: check:serial must run `pnpm run build` before `pnpm run test:prepared`",
    );
  }
  if (
    graph.rootLocation.manifest.scripts["test:prepared"] !==
    "node scripts/check/run-prepared-package-tests.mjs --root"
  ) {
    throw new Error("check graph: test:prepared is not the prepared-output root runner");
  }
  const rootLocation = graph.rootLocation;
  const plain = { env: {}, locks: [] };

  // Gates ahead of the build in the serial chain observe the previous outputs, so
  // the TypeScript build (which cleans every dist) starts only after they finish.
  const preBuild = chain
    .slice(0, buildAt)
    .flatMap((segment) => graph.expandCommand(rootLocation, segment, { ...plain, deps: [] }));

  const capture = graph.leaf(rootLocation, stateCommand("capture"), { ...plain, deps: [] });
  const typescript = graph.leaf(rootLocation, "pnpm run build:typescript", {
    ...plain,
    deps: preBuild,
  });
  const native = nativeCommand(graph, nativeJobs);
  const nativeId = graph.leaf(native.host, native.command, { ...plain, deps: [] });
  // The serial build stages the per-platform native packages after both builds; the native build
  // rewrites provenance.json, so stale staged copies must be rewritten here too.
  const staged = graph.leaf(rootLocation, "node scripts/build/native-packages.mjs", {
    ...plain,
    deps: [typescript, nativeId],
  });
  const record = graph.leaf(rootLocation, stateCommand("record"), {
    ...plain,
    deps: [capture, typescript, nativeId, staged],
  });
  const assertBefore = graph.leaf(rootLocation, stateCommand("assert"), {
    ...plain,
    deps: [record],
  });

  // Cargo serialises the compile steps on the shared target directory's lock, so the fmt and clippy
  // pass, the test build and the native build queue there while the node steps run. The test
  // binaries read the built packages, so they start once those are recorded.
  const cargoEnv = { CARGO_BUILD_JOBS: String(rustJobs), RUST_TEST_THREADS: "2" };
  const rustStep = (scope, deps) =>
    graph.leaf(rootLocation, `node scripts/check/check-rust.mjs --${scope}`, {
      ...plain,
      env: cargoEnv,
      deps,
    });
  rustStep("static", []);
  // The test binaries run one cargo invocation each, mostly start-up: shards run side by side.
  const rustBuild = rustStep("build", []);
  for (let shard = 1; shard <= RUST_TEST_SHARDS; shard += 1) {
    graph.leaf(
      rootLocation,
      `node scripts/check/check-rust.mjs --run --shard=${shard}/${RUST_TEST_SHARDS}`,
      {
        ...plain,
        env: cargoEnv,
        deps: [rustBuild, record],
      },
    );
  }

  for (const segment of chain.slice(buildAt + 1, testAt)) {
    graph.expandCommand(rootLocation, segment, { ...plain, deps: [typescript] });
  }

  const tests = graph.expandScript(rootLocation, "test", {
    env: { [PREPARED_OUTPUTS_ENV]: "1" },
    locks: [],
    deps: [assertBefore],
  });
  graph.add({
    id: ". :: prepared outputs unchanged by tests",
    command: stateCommand("assert"),
    cwd: root,
    env: { PATH: [join(root, "node_modules", ".bin"), env.PATH ?? ""].join(delimiter) },
    deps: [...new Set(tests)],
    locks: [],
    cpu: 1,
    memoryMb: 400,
  });

  for (const segment of chain.slice(testAt + 1)) {
    graph.expandCommand(rootLocation, segment, { ...plain, deps: [record] });
  }
  return [...graph.tasks.values()];
}

/** Tasks matching `pattern` plus everything they transitively need. */
export function selectTasks(tasks, pattern) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const selected = new Set();
  const include = (id) => {
    if (selected.has(id)) return;
    selected.add(id);
    for (const dep of byId.get(id).deps) include(dep);
  };
  for (const task of tasks) if (pattern.test(task.id)) include(task.id);
  return tasks.filter((task) => selected.has(task.id));
}

/** Drops tasks matching `pattern`; their dependents treat them as already satisfied. */
export function skipTasks(tasks, pattern) {
  const dropped = new Set(tasks.filter((task) => pattern.test(task.id)).map((task) => task.id));
  return tasks
    .filter((task) => !dropped.has(task.id))
    .map((task) => ({ ...task, deps: task.deps.filter((dep) => !dropped.has(dep)) }));
}
