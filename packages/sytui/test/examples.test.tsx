// The apps under examples/ are what people copy and what `sytui starter --template` writes, so each
// one is driven as a user would. Their tests use `node:test`, which the starter's projects run;
// here vitest stands in for it.
import { it, vi } from "vitest";

vi.mock("node:test", () => ({ default: it }));

await import("../../../examples/chat/app.test.tsx");
await import("../../../examples/logs/app.test.tsx");
await import("../../../examples/settings/app.test.tsx");
