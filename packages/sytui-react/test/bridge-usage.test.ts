import { expect, it } from "vitest";
import { createLegacyUsage } from "@sytui/react";

it("counts bridge mounts and updates by component, and style props and root fallbacks apart", () => {
  const usage = createLegacyUsage();
  expect(usage.snapshot).toEqual({
    bridgeMounts: 0,
    bridgeUpdates: 0,
    rootFallbacks: 0,
    styleProps: 0,
    byComponent: {},
  });
  usage.record("Button");
  usage.record("Button", "update");
  usage.record("Card", "mount");
  usage.record("style-prop");
  usage.record("root-fallback");
  expect(usage.snapshot).toEqual({
    bridgeMounts: 2,
    bridgeUpdates: 1,
    rootFallbacks: 1,
    styleProps: 1,
    byComponent: { Button: 2, Card: 1, "style-prop": 1, "root-fallback": 1 },
  });
});

it("hands out snapshots that later records do not change", () => {
  const usage = createLegacyUsage();
  usage.record("Button");
  const before = usage.snapshot;
  usage.record("Button");
  expect(before.bridgeMounts).toBe(1);
  expect(before.byComponent).toEqual({ Button: 1 });
  expect(usage.snapshot.bridgeMounts).toBe(2);
});
