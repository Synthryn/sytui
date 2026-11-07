import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

import type { ResidentMemoryAccounting } from "./process-boundary.ts";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const BYTES_PER_KILOBYTE = 1_024;
const PROCESS_MEMORY_POLL_MS = 25;
const MAX_MONITORED_PROCESSES = 256;
const execFileAsync = promisify(execFile);

interface ResidentMemoryMonitorEntry {
  readonly accounting: ResidentMemoryAccounting;
  readonly limitBytes: number;
  readonly cgroupPath: string | null;
  readonly onViolation: () => void;
  readonly onUnavailable: (cause: Error) => void;
}

export interface ResidentMemoryMonitorReservation {
  attach(
    pid: number,
    accounting: ResidentMemoryAccounting,
    limitBytes: number,
    cgroupPath: string | null,
    onViolation: () => void,
    onUnavailable: (cause: Error) => void,
  ): (() => void) | null;
  release(): void;
}

class SharedResidentMemoryMonitor {
  readonly #entries = new Map<number, ResidentMemoryMonitorEntry>();
  #reservations = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #checkInFlight = false;

  reserve(): ResidentMemoryMonitorReservation | null {
    if (this.#entries.size + this.#reservations >= MAX_MONITORED_PROCESSES) return null;
    this.#reservations += 1;
    let released = false;
    return {
      attach: (
        pid,
        accounting,
        limitBytes,
        cgroupPath,
        onViolation,
        onUnavailable,
      ): (() => void) | null => {
        if (released || this.#entries.has(pid)) return null;
        this.#entries.set(pid, {
          accounting,
          limitBytes,
          cgroupPath,
          onViolation,
          onUnavailable,
        });
        this.#reservations -= 1;
        released = true;
        if (this.#timer === null) {
          this.#timer = setInterval(() => void this.#check(), PROCESS_MEMORY_POLL_MS);
          this.#timer.unref();
        }
        return () => {
          this.#entries.delete(pid);
          if (this.#entries.size === 0 && this.#timer !== null) {
            clearInterval(this.#timer);
            this.#timer = null;
          }
        };
      },
      release: (): void => {
        if (released) return;
        released = true;
        this.#reservations -= 1;
      },
    };
  }

  register(
    accounting: ResidentMemoryAccounting,
    pid: number,
    limitBytes: number,
    cgroupPath: string | null,
    onViolation: () => void,
    onUnavailable: (cause: Error) => void,
  ): (() => void) | null {
    const reservation = reserveResidentMemoryMonitor();
    if (reservation === null) return null;
    const release = reservation.attach(
      pid,
      accounting,
      limitBytes,
      cgroupPath,
      onViolation,
      onUnavailable,
    );
    if (release === null) reservation.release();
    return release;
  }

  async #check(): Promise<void> {
    if (this.#checkInFlight || this.#entries.size === 0) return;
    this.#checkInFlight = true;
    const entries = [...this.#entries.entries()];
    try {
      const accounting = entries[0]?.[1].accounting;
      if (
        accounting === undefined ||
        entries.some(([, entry]) => entry.accounting !== accounting)
      ) {
        throw new Error("Component process memory accounting backend changed");
      }
      const readings = await residentMemorySnapshot(accounting, entries);
      for (const [pid, entry] of entries) {
        if (!this.#entries.has(pid)) continue;
        const residentBytes = readings.get(pid);
        if (residentBytes === null) continue;
        if (residentBytes === undefined) {
          entry.onUnavailable(new Error("Component process RSS accounting omitted a process"));
        } else if (residentBytes > entry.limitBytes) {
          entry.onViolation();
        }
      }
    } catch (cause: unknown) {
      const error =
        cause instanceof Error ? cause : new Error("Component process memory accounting failed");
      for (const [pid, entry] of entries) {
        if (this.#entries.has(pid)) entry.onUnavailable(error);
      }
    } finally {
      this.#checkInFlight = false;
    }
  }
}

/** @public Probed by the packed-consumer check (pack-extension-host-check.mjs). */
export const SHARED_RESIDENT_MEMORY_MONITOR = new SharedResidentMemoryMonitor();

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const REFLECT_APPLY = Reflect.apply;
type ResidentMemoryMonitorReserve = (
  this: SharedResidentMemoryMonitor,
) => ResidentMemoryMonitorReservation | null;
const RESIDENT_MEMORY_MONITOR_RESERVE: ResidentMemoryMonitorReserve = (() => {
  const method: unknown = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(
    SharedResidentMemoryMonitor.prototype,
    "reserve",
  )?.value;
  if (!isResidentMemoryMonitorReserve(method)) {
    throw new TypeError("the resident memory monitor reservation operation is unavailable");
  }
  return method;
})();

function isResidentMemoryMonitorReserve(value: unknown): value is ResidentMemoryMonitorReserve {
  return typeof value === "function";
}

export function reserveResidentMemoryMonitor(): ResidentMemoryMonitorReservation | null {
  return REFLECT_APPLY(RESIDENT_MEMORY_MONITOR_RESERVE, SHARED_RESIDENT_MEMORY_MONITOR, []);
}

async function residentMemorySnapshot(
  accounting: ResidentMemoryAccounting,
  entries: readonly (readonly [number, ResidentMemoryMonitorEntry])[],
): Promise<ReadonlyMap<number, number | null>> {
  if (accounting === "cgroup-memory") return await readCgroupMemorySnapshot(entries);
  const pids = entries.map(([pid]) => pid);
  const result = await execFileAsync("/bin/ps", ["-o", "pid=,rss=", "-p", pids.join(",")], {
    encoding: "buffer",
    maxBuffer: 16 * 1024,
    env: { LC_ALL: "C", LANG: "C", PATH: "/usr/bin:/bin" },
  });
  const output = decodeProcessOutput(result.stdout);
  if (output === undefined) throw new Error("Component process RSS accounting returned no output");
  return parseResidentMemoryRows(output, pids);
}

async function readCgroupMemorySnapshot(
  entries: readonly (readonly [number, ResidentMemoryMonitorEntry])[],
): Promise<ReadonlyMap<number, number | null>> {
  const readings = new Map<number, number | null>();
  await Promise.all(
    entries.map(async ([pid, entry]) => {
      const cgroupPath = entry.cgroupPath;
      if (cgroupPath === null) {
        throw new Error("Component process cgroup accounting is unavailable");
      }
      try {
        const contents = await readFile(`${cgroupPath}/memory.current`, "utf8");
        const bytes = Number(contents.trim());
        if (!Number.isSafeInteger(bytes) || bytes < 0) {
          throw new Error("Component process cgroup accounting returned an invalid value");
        }
        readings.set(pid, bytes);
      } catch (cause: unknown) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
          readings.set(pid, null);
          return;
        }
        throw cause;
      }
    }),
  );
  return readings;
}

function parseResidentMemoryRows(
  output: string,
  pids: readonly number[],
): Map<number, number | null> {
  const expected = new Set(pids);
  const readings = new Map<number, number | null>(pids.map((pid) => [pid, null]));
  for (const line of output.split(/\r?\n/u)) {
    if (line.trim() === "") continue;
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error("Component process RSS accounting returned an invalid row");
    }
    const pid = Number(match[1]);
    const kilobytes = Number(match[2]);
    if (!expected.has(pid) || readings.get(pid) !== null || !Number.isSafeInteger(kilobytes)) {
      throw new Error("Component process RSS accounting returned a duplicate or invalid row");
    }
    readings.set(pid, safeResidentBytes(kilobytes));
  }
  return readings;
}

function safeResidentBytes(kilobytes: number): number {
  const bytes = kilobytes * BYTES_PER_KILOBYTE;
  if (!Number.isSafeInteger(bytes)) {
    throw new Error("Component artifact process RSS accounting returned an invalid value");
  }
  return bytes;
}
