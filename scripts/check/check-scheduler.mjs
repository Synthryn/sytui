import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

const OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024;
const KILL_GRACE_MS = 5_000;
const DEFAULT_DURATION_SECONDS = 10;

/**
 * @typedef {object} CheckTask
 * @property {string} id Unique task identifier.
 * @property {string} command Shell command (POSIX `sh -c`).
 * @property {string} cwd
 * @property {Record<string, string>} [env] Overrides merged over the base environment.
 * @property {string[]} [deps] Task ids that must pass first.
 * @property {number} [cpu] CPU slots held while running (default 1).
 * @property {number} [memoryMb] Memory budget units held while running (default 256).
 * @property {string[]} [locks] Tasks sharing a lock never run concurrently (beyond its permits).
 */

function validate(tasks) {
  const byId = new Map();
  for (const task of tasks) {
    if (typeof task.id !== "string" || task.id.length === 0) throw new Error("task id is missing");
    if (byId.has(task.id)) throw new Error(`duplicate task id: ${task.id}`);
    byId.set(task.id, task);
  }
  for (const task of tasks) {
    for (const dep of task.deps ?? []) {
      if (!byId.has(dep)) throw new Error(`task ${task.id} depends on unknown task ${dep}`);
    }
  }
  const state = new Map();
  const visit = (id, trail) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1)
      throw new Error(`task dependency cycle: ${[...trail, id].join(" -> ")}`);
    state.set(id, 1);
    for (const dep of byId.get(id).deps ?? []) visit(dep, [...trail, id]);
    state.set(id, 2);
  };
  for (const task of tasks) visit(task.id, []);
  return byId;
}

/** Longest remaining path (own duration plus the heaviest dependent chain) per task. */
export function criticalPaths(tasks, durations = new Map()) {
  const byId = validate(tasks);
  const dependents = new Map(tasks.map((task) => [task.id, []]));
  for (const task of tasks) for (const dep of task.deps ?? []) dependents.get(dep).push(task.id);
  const memo = new Map();
  const length = (id) => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const own = durations.get(id) ?? DEFAULT_DURATION_SECONDS;
    const tail = Math.max(0, ...dependents.get(id).map(length));
    memo.set(id, own + tail);
    return own + tail;
  };
  for (const id of byId.keys()) length(id);
  return memo;
}

/** A lock admits `permits[lock]` holders at once (default one). */
const lockFree = (held, locks, permits) =>
  locks.every((lock) => (held.get(lock) ?? 0) < (permits[lock] ?? 1));
const holdLocks = (held, locks, delta) => {
  for (const lock of locks) held.set(lock, (held.get(lock) ?? 0) + delta);
};

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already exited
    }
  }
}

function runShell(task, baseEnv, spawnProcess) {
  return new Promise((resolve) => {
    const chunks = [];
    let retained = 0;
    let truncated = false;
    const child = spawnProcess("sh", ["-c", task.command], {
      cwd: task.cwd,
      env: { ...baseEnv, ...task.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const collect = (chunk) => {
      chunks.push(chunk);
      retained += chunk.length;
      while (retained > OUTPUT_LIMIT_BYTES && chunks.length > 1) {
        retained -= chunks.shift().length;
        truncated = true;
      }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    let settled = false;
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8");
      resolve({
        code,
        signal,
        error,
        output: truncated ? `[earlier output truncated]\n${text}` : text,
      });
    };
    child.on("error", (error) => finish(null, null, error));
    child.on("close", (code, signal) => finish(code, signal, undefined));
    task.kill = (signal) => killGroup(child, signal);
  });
}

function skipBlockedTasks(tasks, status, settle) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of tasks) {
      if (status.get(task.id) !== "pending") continue;
      const blocker = (task.deps ?? []).find((dep) => {
        const depStatus = status.get(dep);
        return depStatus === "failed" || depStatus === "skipped" || depStatus === "cancelled";
      });
      if (blocker === undefined) continue;
      settle(task, {
        status: "skipped",
        reason: `dependency ${blocker} did not pass`,
        startMs: null,
        durationMs: 0,
      });
      changed = true;
    }
  }
}

/**
 * When the running tasks will have freed enough CPU and memory for `head`, by their expected end
 * (`ends`: task id to time), and no earlier than `now`.
 */
function reservedStart(head, running, ends, used, limits) {
  const now = performance.now();
  let [cpu, memory] = used;
  const need = (task) => ({
    cpu: Math.min(task.cpu ?? 1, limits.cpu),
    memory: Math.min(task.memoryMb ?? 256, limits.memory),
  });
  const endings = [...running.values()]
    .map((task) => ({ task, end: Math.max(now, ends.get(task.id)) }))
    .toSorted((left, right) => left.end - right.end);
  for (const { task, end } of endings) {
    cpu -= need(task).cpu;
    memory -= need(task).memory;
    if (cpu + need(head).cpu <= limits.cpu && memory + need(head).memory <= limits.memory)
      return end;
  }
  return now;
}

/** Marks what never started as cancelled and returns the results in task order. */
function settleUnstarted(tasks, status, results, settle) {
  for (const task of tasks) {
    if (status.get(task.id) === "pending") {
      settle(task, { status: "cancelled", reason: "not started", startMs: null, durationMs: 0 });
    }
  }
  return tasks.map((task) => results.get(task.id));
}

/** Tasks whose dependencies all passed, heaviest remaining chain first. */
function readyTasks(tasks, status, priority) {
  return tasks
    .filter(
      (task) =>
        status.get(task.id) === "pending" &&
        (task.deps ?? []).every((dep) => status.get(dep) === "passed"),
    )
    .toSorted((left, right) => priority.get(right.id) - priority.get(left.id));
}

/**
 * Runs `tasks` honouring dependencies, CPU/memory budgets and locks.
 * Longest-remaining-path first; a failure skips dependents and (by default)
 * cancels everything still running. A task that needs more CPU or memory than is free holds a
 * reservation: a lower-priority task starts meanwhile only if it is expected to end before the
 * reserved task can start (backfill), so wide tasks are not starved by a stream of small ones.
 */
export async function runTasks(
  tasks,
  {
    cpuBudget,
    memoryBudgetMb,
    baseEnv = process.env,
    durations = new Map(),
    failFast = true,
    lockPermits = {},
    spawnProcess = spawn,
    onStart = () => {},
    onFinish = () => {},
    signal,
  },
) {
  validate(tasks);
  const priority = criticalPaths(tasks, durations);
  const status = new Map(tasks.map((task) => [task.id, "pending"]));
  const results = new Map();
  const running = new Map();
  const expectedEnd = new Map();
  const heldLocks = new Map();
  let cpuUsed = 0;
  let memoryUsed = 0;
  let cancelled = false;
  const startedAt = performance.now();

  const estimateMs = (task) => 1000 * (durations.get(task.id) ?? DEFAULT_DURATION_SECONDS);
  const limits = { cpu: cpuBudget, memory: memoryBudgetMb };
  const cpuOf = (task) => Math.min(task.cpu ?? 1, cpuBudget);
  const memoryOf = (task) => Math.min(task.memoryMb ?? 256, memoryBudgetMb);

  const settle = (task, outcome) => {
    status.set(task.id, outcome.status);
    results.set(task.id, { id: task.id, ...outcome });
    onFinish(results.get(task.id));
  };

  const cancelRemaining = (reason) => {
    cancelled = true;
    for (const task of running.values()) task.kill?.("SIGTERM");
    const timer = setTimeout(() => {
      for (const task of running.values()) task.kill?.("SIGKILL");
    }, KILL_GRACE_MS);
    timer.unref();
    for (const task of tasks) {
      if (status.get(task.id) === "pending") {
        settle(task, { status: "cancelled", reason, startMs: null, durationMs: 0 });
      }
    }
  };

  const onAbort = () => cancelRemaining("interrupted");
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();

  await new Promise((resolveAll) => {
    const schedule = () => {
      if (!cancelled) {
        skipBlockedTasks(tasks, status, settle);
        const ready = readyTasks(tasks, status, priority);
        let reservedAt;
        for (const task of ready) {
          const cpu = cpuOf(task);
          const memory = memoryOf(task);
          const locks = task.locks ?? [];
          const resourcesFit =
            running.size === 0 ||
            (cpuUsed + cpu <= cpuBudget && memoryUsed + memory <= memoryBudgetMb);
          if (!resourcesFit) {
            if (reservedAt === undefined && lockFree(heldLocks, locks, lockPermits)) {
              reservedAt = reservedStart(task, running, expectedEnd, [cpuUsed, memoryUsed], limits);
            }
            continue;
          }
          const lockBlocked = running.size > 0 && !lockFree(heldLocks, locks, lockPermits);
          const outlastsReservation =
            reservedAt !== undefined && performance.now() + estimateMs(task) > reservedAt;
          if (!lockBlocked && !outlastsReservation) start(task, cpu, memory, locks);
        }
      }
      if (running.size === 0) resolveAll();
    };

    const start = (task, cpu, memory, locks) => {
      status.set(task.id, "running");
      running.set(task.id, task);
      cpuUsed += cpu;
      memoryUsed += memory;
      holdLocks(heldLocks, locks, 1);
      const taskStart = performance.now();
      expectedEnd.set(task.id, taskStart + estimateMs(task));
      onStart(task, { cpuUsed, running: running.size });
      const complete = async () => {
        const outcome = await runShell(task, baseEnv, spawnProcess);
        running.delete(task.id);
        expectedEnd.delete(task.id);
        cpuUsed -= cpu;
        memoryUsed -= memory;
        holdLocks(heldLocks, locks, -1);
        const durationMs = performance.now() - taskStart;
        const passed = outcome.code === 0 && outcome.signal === null && outcome.error === undefined;
        settle(task, {
          status: cancelled && !passed ? "cancelled" : passed ? "passed" : "failed",
          code: outcome.code,
          signal: outcome.signal,
          error: outcome.error,
          output: outcome.output,
          startMs: taskStart - startedAt,
          durationMs,
        });
        if (!passed && !cancelled && failFast) cancelRemaining(`${task.id} failed`);
        schedule();
      };
      void complete();
    };

    schedule();
  });
  signal?.removeEventListener("abort", onAbort);

  const ordered = settleUnstarted(tasks, status, results, settle);
  return {
    ok: ordered.every((result) => result.status === "passed"),
    wallMs: performance.now() - startedAt,
    results: ordered,
  };
}
