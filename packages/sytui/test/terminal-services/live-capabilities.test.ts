import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createCapabilityInspection } from "../../src/capabilities.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import { CapabilityLedger } from "../../src/host/capability.ts";
import { createSourceApp } from "../../src/host-app.ts";
import { InlineBridge } from "../../src/inline-bridge.ts";
import { useCapabilities, useEnvironment } from "../../src/index.ts";
import type { AppServices } from "../../src/react/index.ts";
import { UNAVAILABLE_CLIPBOARD } from "../../src/terminal-services/clipboard.ts";
import {
  detectEnvironment,
  observedReader,
  stableReader,
} from "../../src/terminal-services/environment.ts";
import { appOptions, stripAnsiCsi, TestInput, TestOutput } from "../public-facade-fixtures.ts";
import { eventually } from "../support/eventually.ts";

const text = (output: TestOutput): string =>
  stripAnsiCsi(new TextDecoder().decode(Uint8Array.from(output.bytes)));

function services(ledger: CapabilityLedger): AppServices {
  const capabilities = createCapabilityInspection(ledger);
  return {
    exit: () => undefined,
    inline: new InlineBridge(),
    clearScrollback: () => Promise.reject(new Error("unused")),
    setWorkingDirectory: () => undefined,
    suspend: () => undefined,
    repaint: () => undefined,
    withTerminal: async (work) => work(),
    setMouseReporting: () => undefined,
    clipboard: { ...UNAVAILABLE_CLIPBOARD, write: () => Promise.reject(new Error("unused")) },
    notify: () => Promise.reject(new Error("unused")),
    terminalTitle: () => Promise.reject(new Error("unused")),
    writeSequence: () => Promise.reject(new Error("unused")),
    terminalProgress: () => Promise.reject(new Error("unused")),
    programStatusSupport: () => Promise.reject(new Error("unused")),
    terminalColors: () => Promise.reject(new Error("unused")),
    capabilities,
    environment: observedReader(
      capabilities.subscribe,
      stableReader(() => detectEnvironment({ environment: {}, capabilities })),
    ),
    capabilitySnapshot: stableReader(() => capabilities.snapshot),
  };
}

function observeClipboard(ledger: CapabilityLedger): void {
  ledger.observe({
    feature: "clipboard",
    state: "observed",
    route: "direct",
    routeGeneration: "1",
    epoch: "1",
    source: "probe-reply",
    observedAt: "1",
  });
}

describe("the environment reader", () => {
  it("works the environment out once, however many elements ask, until evidence arrives", () => {
    const ledger = new CapabilityLedger({ route: "direct", routeGeneration: "1", epoch: "1" });
    const capabilities = createCapabilityInspection(ledger);
    let detections = 0;
    const environment = observedReader(capabilities.subscribe, () => {
      detections += 1;
      return detectEnvironment({ environment: {}, capabilities });
    });
    for (let element = 0; element < 100; element += 1) environment();
    expect([detections, environment().clipboard.value]).toEqual([1, "unknown"]);
    observeClipboard(ledger);
    expect(environment().clipboard.value).not.toBe("unknown");
    expect(detections).toBe(2);
  });
});

describe("capability hooks follow evidence that lands after the first render", () => {
  const apps: { close: () => Promise<unknown> }[] = [];
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.close();
  });

  it("re-renders useCapabilities and useEnvironment consumers on a probe reply, with no polling", async () => {
    const ledger = new CapabilityLedger({ route: "direct", routeGeneration: "1", epoch: "1" });
    const renders = { count: 0, objects: new Set<unknown>(), latest: "" };
    function Consumer(): ReactElement {
      const capabilities = useCapabilities();
      const environment = useEnvironment();
      renders.count += 1;
      renders.objects.add(capabilities);
      renders.latest = `${capabilities.get("clipboard").state}/${environment.clipboard.value}`;
      return createElement(
        "view",
        null,
        createElement("text", null, `capability ${capabilities.get("clipboard").state}`),
        createElement("text", null, `environment ${environment.clipboard.value}`),
      );
    }
    const assembly = createDirectAppAssembly({ app: services(ledger) });
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(new TestInput(), output),
      actions: assembly.actionRegistry,
      source: assembly.source,
    });
    apps.push(app);
    assembly.render(createElement(Consumer));
    await app.start();
    await eventually(() => expect(renders.latest).toBe("unknown/unknown"));
    const first = renders.count;

    observeClipboard(ledger);
    await eventually(() => expect(renders.latest).toBe("observed/osc52"));
    await eventually(() => expect(text(output)).toContain("osc52"));
    expect(renders.count).toBeGreaterThan(first);
    expect(renders.objects.size).toBe(2);

    ledger.beginRoute("direct", "2", "1");
    await eventually(() => expect(renders.latest).toBe("unknown/unknown"));
  });
});

describe("capability inspection subscription", () => {
  it("notifies on an accepted observation, not a quarantined one, and stops after unsubscribe", () => {
    const ledger = new CapabilityLedger({ route: "direct", routeGeneration: "1", epoch: "1" });
    const inspection = createCapabilityInspection(ledger);
    let calls = 0;
    const stop = inspection.subscribe(() => (calls += 1));
    const observation = {
      feature: "cursor",
      state: "observed" as const,
      route: "direct",
      routeGeneration: "1",
      source: "environment" as const,
      observedAt: "0",
    };
    ledger.observe(observation);
    ledger.observe({ ...observation, routeGeneration: "9" });
    expect(calls).toBe(1);
    stop();
    ledger.observe(observation);
    expect(calls).toBe(1);
  });
});
