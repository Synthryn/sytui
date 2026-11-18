import { expect } from "vitest";
import {
  CapabilityLedger,
  ProbeBroker,
  ProbeBrokerError,
  type ActiveProbeSnapshot,
  type CapabilityProbe,
  type InputReplyEvent,
  type ProbeLeaseContext,
  type ProbeLifecycleScheduler,
  type ProbeParserLeaseController,
  type ProbeQuerySink,
  type ProbeReplyEnvelope,
  type TerminalProbeQuery,
} from "../../src/host/index.ts";

export interface ProbeHarness {
  readonly ledger: CapabilityLedger;
  readonly broker: ProbeBroker;
  readonly contexts: ProbeLeaseContext[];
  readonly queries: TerminalProbeQuery[];
  readonly calls: string[];
}

export interface Deferred<Value> {
  readonly promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

export function deferred<Value>(): Deferred<Value> {
  let rejectPromise: ((reason: unknown) => void) | undefined;
  let resolvePromise: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    reject(reason) {
      if (rejectPromise === undefined) throw new Error("missing deferred rejecter");
      rejectPromise(reason);
    },
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("missing deferred resolver");
      resolvePromise(value);
    },
  };
}

export interface LifecycleSchedulerHarness {
  readonly scheduler: ProbeLifecycleScheduler;
  readonly timeouts: readonly ScheduledLifecycleTimeout[];
}

export interface ScheduledLifecycleTimeout {
  readonly timeout: Deferred<void>;
  cancelled: boolean;
}

export function lifecycleScheduler(): LifecycleSchedulerHarness {
  const timeouts: ScheduledLifecycleTimeout[] = [];
  return {
    scheduler: {
      schedule() {
        const timeout = deferred<void>();
        const scheduled = { cancelled: false, timeout };
        timeouts.push(scheduled);
        return {
          cancel() {
            scheduled.cancelled = true;
          },
          expired: timeout.promise,
        };
      },
    },
    timeouts,
  };
}

export function lifecycleTimeout(
  harness: LifecycleSchedulerHarness,
  index: number,
): Deferred<void> {
  const timeout = harness.timeouts.filter((scheduled) => !scheduled.cancelled)[index]?.timeout;
  if (timeout === undefined) throw new Error("missing lifecycle timeout");
  return timeout;
}

export async function settleMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

export function oversizedPrivateCause(): string {
  return `ghp_${"x".repeat(10_000)}`;
}

export function assertRedactedError(error: ProbeBrokerError, privateValue: string): void {
  expect(error.message).not.toContain(privateValue);
  expect(error.received).not.toContain(privateValue);
  expect(error.message.length).toBeLessThan(256);
  expect(error.received.length).toBeLessThan(256);
  expect(error.cause).toBeUndefined();
  expect(error.causeMetadata).toMatchObject({ name: "Error", redacted: true });
}

export async function captureProbeError(action: () => Promise<unknown>): Promise<ProbeBrokerError> {
  try {
    await action();
  } catch (cause: unknown) {
    if (cause instanceof ProbeBrokerError) return cause;
    if (cause instanceof Error) throw cause;
    throw new Error("expected probe broker error", { cause });
  }
  throw new Error("expected probe broker error");
}

export function createHarness(): ProbeHarness {
  const contexts: ProbeLeaseContext[] = [];
  const queries: TerminalProbeQuery[] = [];
  const calls: string[] = [];
  const parserLeases: ProbeParserLeaseController = {
    acquire(context) {
      contexts.push(context);
      calls.push(`acquire:${context.leaseId}`);
      return {
        ...context,
        release() {
          calls.push(`release:${context.leaseId}`);
        },
      };
    },
  };
  const querySink: ProbeQuerySink = {
    send(query, context) {
      queries.push(query);
      calls.push(`send:${context.leaseId}`);
    },
  };
  const ledger = new CapabilityLedger({
    route: "terminal-route",
    routeGeneration: "1",
    epoch: "4",
  });
  const broker = new ProbeBroker({ ledger, parserLeases, querySink });
  return { ledger, broker, contexts, queries, calls };
}

export function capabilityProbe(
  feature = "osc-8",
  overrides: Readonly<Partial<CapabilityProbe>> = {},
): CapabilityProbe {
  return {
    probeId: `probe-${feature}`,
    feature,
    query: { family: "terminal", operation: "capability", parameters: [feature] },
    timeoutMs: 20,
    maxReplies: 2,
    resolve(normalizedReply) {
      if (normalizedReply.kind !== "osc" || normalizedReply.command !== "777") return null;
      return normalizedReply.payload === "ok"
        ? { state: "observed", recognition: "confirmed" }
        : { state: "unsupported", recognition: "confirmed" };
    },
    ...overrides,
  };
}

export function currentContext(harness: ProbeHarness): ProbeLeaseContext {
  const context = harness.contexts.at(-1);
  if (context === undefined) throw new Error("missing probe lease context");
  return context;
}

export function requireValue<Value>(value: Value | null, message: string): Value {
  if (value === null) throw new Error(message);
  return value;
}

export function activeProbe(broker: ProbeBroker): ActiveProbeSnapshot {
  const active = broker.snapshot.active;
  if (active === null) throw new Error("missing active probe");
  return active;
}

export function reply(
  context: ProbeLeaseContext,
  overrides: Readonly<Partial<InputReplyEvent>> = {},
  envelope: Readonly<Partial<Omit<ProbeReplyEnvelope, "reply">>> = {},
): ProbeReplyEnvelope {
  return {
    reply: {
      type: "reply",
      kind: "osc",
      command: "777",
      payload: "ok",
      routeGeneration: context.routeGeneration,
      ...overrides,
    },
    routeGeneration: context.routeGeneration,
    epoch: context.epoch,
    leaseId: context.leaseId,
    atMs: 2,
    ...envelope,
  };
}
