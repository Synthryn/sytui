import type { LegacyUsage, LegacyUsageSnapshot } from "./direct/contract.ts";

/** Counts what still runs through the legacy pipeline; C7.5 removes the bridge once every counter stays zero. */
export function createLegacyUsage(): LegacyUsage {
  let bridgeMounts = 0;
  let bridgeUpdates = 0;
  let rootFallbacks = 0;
  let styleProps = 0;
  const byComponent = new Map<string, number>();
  return {
    record(component, phase = "mount"): void {
      byComponent.set(component, (byComponent.get(component) ?? 0) + 1);
      if (component === "style-prop") styleProps += 1;
      else if (component === "root-fallback") rootFallbacks += 1;
      else if (phase === "update") bridgeUpdates += 1;
      else bridgeMounts += 1;
    },
    get snapshot(): LegacyUsageSnapshot {
      return Object.freeze({
        bridgeMounts,
        bridgeUpdates,
        rootFallbacks,
        styleProps,
        byComponent: Object.freeze(Object.fromEntries(byComponent)),
      });
    },
  };
}
