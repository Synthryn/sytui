import { describe, expect, it } from "vitest";
import {
  CapabilityLedger,
  ProbeBroker,
  ProbeBrokerError,
  type ProbeLeaseContext,
} from "../../src/host/index.ts";
import {
  oversizedPrivateCause,
  assertRedactedError,
  captureProbeError,
  createHarness,
  capabilityProbe,
  currentContext,
  activeProbe,
  reply,
} from "./probe-support.ts";

describe("SyTUI capability probe broker resolution and redaction", () => {
  it("records one resolved feature without enabling a sibling", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("mouse"), 1);

    await expect(harness.broker.handleReply(reply(currentContext(harness)))).resolves.toMatchObject(
      {
        outcome: "resolved",
        feature: "mouse",
        state: "observed",
      },
    );
    expect(harness.ledger.get("mouse")).toMatchObject({
      state: "observed",
      source: "probe-reply",
      epoch: "4",
    });
    expect(harness.ledger.get("kitty-keyboard").state).toBe("unknown");
    expect(harness.broker.snapshot.active).toBeNull();
  });

  it("bounds unmatched replies and leaves the feature unknown", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe(), 1);
    const context = currentContext(harness);

    await expect(
      harness.broker.handleReply(reply(context, { command: "unrelated" })),
    ).resolves.toMatchObject({ outcome: "unmatched", state: null });
    await expect(
      harness.broker.handleReply(reply(context, { command: "unrelated" }, { atMs: 3 })),
    ).resolves.toMatchObject({
      outcome: "quarantined",
      reason: "reply-limit",
      state: "unknown",
    });
    expect(harness.ledger.get("osc-8")).toMatchObject({
      state: "unknown",
      recognition: "unknown",
    });
    expect(harness.calls.filter((call) => call.startsWith("release:"))).toHaveLength(1);
  });

  it("treats probe silence as unknown after the bounded deadline", async () => {
    const harness = createHarness();
    harness.ledger.observe({
      feature: "pixel-geometry",
      state: "unsupported",
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
      source: "terminfo",
      observedAt: "1",
    });
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("pixel-geometry"), 10);

    await expect(harness.broker.advance(30)).resolves.toMatchObject({
      outcome: "pending",
      feature: "pixel-geometry",
    });
    await expect(harness.broker.advance(31)).resolves.toMatchObject({
      outcome: "timed-out",
      feature: "pixel-geometry",
      state: "unknown",
    });
    expect(harness.ledger.get("pixel-geometry")).toMatchObject({
      state: "unsupported",
      source: "terminfo",
    });
  });

  it("quarantines an old route tail without mutating the newer route", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("mouse"), 1);
    const oldContext = currentContext(harness);

    await harness.broker.beginRoute("next-route", "2", "0", 2);
    expect(harness.broker.markFirstUsableFrame("2")).toBe("ready");
    await harness.broker.start(capabilityProbe("images"), 3);
    const newContext = currentContext(harness);

    await expect(
      harness.broker.handleReply(reply(oldContext, {}, { atMs: 4 })),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-route" });
    expect(harness.ledger.get("images").state).toBe("unknown");
    await expect(
      harness.broker.handleReply(reply(newContext, {}, { atMs: 5 })),
    ).resolves.toMatchObject({ outcome: "resolved", feature: "images", state: "observed" });
    expect(harness.ledger.snapshot.routeGeneration).toBe("2");
    expect(harness.ledger.get("mouse").state).toBe("unknown");
  });

  it("quarantines a route tail even when no replacement probe is active", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("mouse"), 1);
    const oldContext = currentContext(harness);

    await harness.broker.beginRoute("next-route", "2", "0", 2);

    await expect(
      harness.broker.handleReply(reply(oldContext, {}, { atMs: 3 })),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-route" });
    expect(harness.ledger.snapshot.routeGeneration).toBe("2");
    expect(harness.ledger.get("mouse").state).toBe("unknown");
  });

  it("quarantines a stale epoch and lease on the same route", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("sync-output"), 1);
    const oldContext = currentContext(harness);

    await harness.broker.beginEpoch("5", 2);
    await harness.broker.start(capabilityProbe("sync-output"), 3);
    const newContext = currentContext(harness);

    await expect(
      harness.broker.handleReply(
        reply(oldContext, { routeGeneration: "1" }, { routeGeneration: "1", atMs: 4 }),
      ),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-epoch" });
    await expect(
      harness.broker.handleReply(reply(newContext, {}, { leaseId: oldContext.leaseId, atMs: 5 })),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-lease" });
    expect(harness.ledger.get("sync-output").state).toBe("unknown");
    await harness.broker.handleReply(reply(newContext, {}, { atMs: 6 }));
    expect(harness.ledger.get("sync-output").state).toBe("observed");
  });

  it("rejects missing or invalid capability epochs before resolution", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe(), 1);
    const context = currentContext(harness);

    const epochless = reply(context);
    expect(Reflect.deleteProperty(epochless, "epoch")).toBe(true);
    await expect(harness.broker.handleReply(epochless)).rejects.toMatchObject({
      code: "SYTUI_PROBE_INVALID_DEFINITION",
    });
    await expect(
      harness.broker.handleReply(reply(context, {}, { epoch: "not-an-epoch", atMs: 3 })),
    ).rejects.toMatchObject({ code: "SYTUI_PROBE_INVALID_DEFINITION" });
    expect(harness.ledger.get("osc-8").state).toBe("unknown");
    expect(harness.broker.snapshot.active).not.toBeNull();

    await expect(
      harness.broker.handleReply(reply(context, {}, { atMs: 4 })),
    ).resolves.toMatchObject({ outcome: "resolved", state: "observed" });
  });

  it("rejects raw controls in semantic queries before acquiring a lease", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    const control = String.fromCharCode(0x1b);

    await expect(
      harness.broker.start(
        capabilityProbe("osc-8", {
          query: { family: "terminal", operation: "capability", parameters: [control] },
        }),
        1,
      ),
    ).rejects.toBeInstanceOf(ProbeBrokerError);
    expect(harness.contexts).toEqual([]);
  });

  it("keeps control-bearing probe identifiers out of typed errors", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    const control = String.fromCharCode(0x1b);
    const error = await captureProbeError(() =>
      harness.broker.start(capabilityProbe("osc-8", { probeId: `probe${control}` }), 1),
    );

    expect(error.message).not.toContain(control);
    expect(error.received).not.toContain(control);
    expect(error.received).toBe("control-containing value");
    expect(harness.contexts).toEqual([]);
  });

  it("redacts token-shaped probe identifiers from typed errors", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    const privateValue = oversizedPrivateCause();
    const error = await captureProbeError(() =>
      harness.broker.start(capabilityProbe("osc-8", { probeId: privateValue }), 1),
    );

    expect(error.message).not.toContain(privateValue);
    expect(error.received).toBe("<redacted>");
    expect(harness.contexts).toEqual([]);
  });

  it("redacts oversized private causes from parser lease acquisition failures", async () => {
    const privateValue = oversizedPrivateCause();
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire() {
          throw new Error(privateValue);
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const error = await captureProbeError(() => broker.start(capabilityProbe(), 1));
    expect(error.code).toBe("SYTUI_PROBE_LEASE_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("redacts oversized private causes from query submission failures", async () => {
    const privateValue = oversizedPrivateCause();
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return { ...context, release: () => undefined };
        },
      },
      querySink: {
        send() {
          throw new Error(privateValue);
        },
      },
    });
    broker.markFirstUsableFrame("1");

    const error = await captureProbeError(() => broker.start(capabilityProbe(), 1));
    expect(error.code).toBe("SYTUI_PROBE_QUERY_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("redacts oversized private causes from lease release failures", async () => {
    const privateValue = oversizedPrivateCause();
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const contexts: ProbeLeaseContext[] = [];
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return {
            ...context,
            release() {
              throw new Error(privateValue);
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    const error = await captureProbeError(() => broker.handleReply(reply(context)));
    expect(error.code).toBe("SYTUI_PROBE_LEASE_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("redacts oversized private causes from probe resolver failures", async () => {
    const privateValue = oversizedPrivateCause();
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(
      capabilityProbe("osc-8", {
        resolve() {
          throw new Error(privateValue);
        },
      }),
      1,
    );

    const error = await captureProbeError(() =>
      harness.broker.handleReply(reply(currentContext(harness))),
    );
    expect(error.code).toBe("SYTUI_PROBE_RESOLVER_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("releases an active parser lease when the broker closes", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe(), 1);
    const context = currentContext(harness);

    await expect(harness.broker.close()).resolves.toMatchObject({ closed: true, active: null });
    expect(harness.calls.at(-1)).toBe(`release:${context.leaseId}`);
    await expect(harness.broker.close()).resolves.toMatchObject({ closed: true });
  });

  it("fails closed when exclusive parser ownership cannot be restored", async () => {
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              throw new Error("lease release failed");
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const active = activeProbe(broker);

    await expect(
      broker.handleReply(
        reply({
          leaseId: active.leaseId,
          probeId: active.probeId,
          feature: active.feature,
          route: "terminal-route",
          routeGeneration: active.routeGeneration,
          epoch: active.epoch,
        }),
      ),
    ).rejects.toMatchObject({ code: "SYTUI_PROBE_LEASE_FAILURE" });
    expect(broker.snapshot.closed).toBe(true);
    expect(ledger.get("osc-8")).toMatchObject({ state: "unknown", source: "fallback" });
    expect(ledger.snapshot.capabilities.evidence).toHaveLength(0);
    await expect(broker.start(capabilityProbe(), 3)).rejects.toMatchObject({
      code: "SYTUI_PROBE_LEASE_FAILURE",
    });
  });
});
