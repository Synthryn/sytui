// The apps under examples/ are what people copy and what `sytui starter --template` writes, so each
// one is driven as a user would. Their tests use `node:test`, which the starter's projects run;
// here vitest stands in for it.
import { describe, expect, it, vi } from "vitest";

vi.mock("node:test", () => ({ default: it }));

await import("../../../examples/chat/app.test.tsx");
await import("../../../examples/logs/app.test.tsx");
await import("../../../examples/settings/app.test.tsx");

describe("example apps", () => {
  it.each([
    ["chat", () => import("../../../examples/chat/app.tsx"), "Chat"],
    ["logs", () => import("../../../examples/logs/app.tsx"), "LogViewer"],
    ["settings", () => import("../../../examples/settings/app.tsx"), "SettingsForm"],
  ] as const)(
    "the %s app exports only components, so a save under `sytui dev` keeps its state",
    async (_template, load, component) => {
      expect(Object.keys(await load())).toEqual([component]);
    },
  );
});
