import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { describe, expect, it } from "vitest";
import { createElement as createLegacyElement, type UIElement, type UIKey } from "@sytui/jsx";
import { jsx as publicJsx } from "../src/legacy-native/jsx-runtime.ts";
import { jsxDEV as publicJsxDEV } from "../src/legacy-native/jsx-dev-runtime.ts";
import { workspaceOxcJsxOptions, workspaceSourceAliases } from "../../../vitest.base.ts";

type ProbeProps = Readonly<Record<string, unknown>>;
type RuntimeFixture = {
  Probe: (props: ProbeProps) => UIElement;
  afterSpread: (spread: ProbeProps) => UIElement;
  beforeSpread: (spread: ProbeProps) => UIElement;
  explicitKey: (key: UIKey | undefined) => UIElement;
  fragment: () => UIElement;
  reset: () => void;
  snapshot: () => Readonly<{ calls: number; props: ProbeProps }>;
  spreadOnly: (spread: ProbeProps) => UIElement;
  withChild: () => UIElement;
};
type LoadedRuntimeFixture = Readonly<{
  fixture: RuntimeFixture;
  transformedCode: string;
}>;

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const fixturePath = fileURLToPath(
  new URL("./fixtures/compiler-runtime-key.fixture.tsx", import.meta.url),
);

function isRuntimeFixture(value: unknown): value is RuntimeFixture {
  if (typeof value !== "object" || value === null) return false;
  return [
    "Probe",
    "afterSpread",
    "beforeSpread",
    "explicitKey",
    "fragment",
    "reset",
    "snapshot",
    "spreadOnly",
    "withChild",
  ].every((name) => {
    const candidate: unknown = Reflect.get(value, name);
    return typeof candidate === "function";
  });
}

async function loadRuntimeFixture(command: "build" | "serve"): Promise<LoadedRuntimeFixture> {
  const server: ViteDevServer = await createServer({
    appType: "custom",
    configFile: false,
    logLevel: "silent",
    oxc: workspaceOxcJsxOptions(command, "sytui/legacy-native"),
    resolve: { alias: workspaceSourceAliases() },
    root: repositoryRoot,
    server: { hmr: false, middlewareMode: true },
  });

  try {
    const transformed = await server.transformRequest(fixturePath, { ssr: true });
    if (transformed === null) throw new Error("Vite did not transform the JSX fixture");

    const loaded: unknown = await server.ssrLoadModule(fixturePath);
    if (!isRuntimeFixture(loaded)) throw new Error("Vite loaded an unexpected JSX fixture");
    return { fixture: loaded, transformedCode: transformed.code };
  } finally {
    await server.close();
  }
}

const developmentRuntime = await loadRuntimeFixture("serve");
const productionRuntime = await loadRuntimeFixture("build");

function expectCompilerCall(
  fixture: RuntimeFixture,
  element: UIElement,
  key: string | null,
  props: ProbeProps = {},
): void {
  expect(element.key).toBe(key);
  expect(fixture.snapshot()).toEqual({ calls: 1, props });
}

describe("public automatic JSX runtime key normalization", () => {
  it.each([
    ["development", developmentRuntime, ".jsxDEV)("],
    ["production", productionRuntime, ".jsx)("],
  ] as const)("normalizes actual %s Oxc output", (_mode, runtime, emittedCall) => {
    expect(runtime.transformedCode).toContain(emittedCall);
    const fixture = runtime.fixture;
    const spread = {
      __self: { ignored: true },
      __source: { fileName: "fixture.tsx" },
      key: "from-spread",
      label: "visible",
    };

    fixture.reset();
    expectCompilerCall(fixture, fixture.beforeSpread(spread), "from-spread", {
      label: "visible",
    });
    fixture.reset();
    expectCompilerCall(fixture, fixture.afterSpread(spread), "after", { label: "visible" });
    fixture.reset();
    expectCompilerCall(fixture, fixture.spreadOnly(spread), "from-spread", {
      label: "visible",
    });

    fixture.reset();
    expectCompilerCall(fixture, fixture.explicitKey(0), "0");
    fixture.reset();
    expectCompilerCall(fixture, fixture.explicitKey(undefined), null);

    fixture.reset();
    const child = fixture.withChild();
    expect(child.key).toBe("child");
    expect(fixture.snapshot()).toEqual({ calls: 1, props: { children: "child" } });

    const fragment = fixture.fragment();
    expect(fragment.kind).toBe("fragment");
    expect(fragment.children).toHaveLength(2);

    fixture.reset();
    expectCompilerCall(fixture, publicJsx(fixture.Probe, { key: null }, "third"), null);
    fixture.reset();
    expectCompilerCall(fixture, publicJsx(fixture.Probe, { key: 0 }, "third"), "0");
    fixture.reset();
    expectCompilerCall(fixture, publicJsx(fixture.Probe, { key: undefined }, "third"), "third");
    fixture.reset();
    expectCompilerCall(fixture, publicJsx(fixture.Probe, {}, 0), "0");
    fixture.reset();
    expectCompilerCall(fixture, publicJsxDEV(fixture.Probe, {}, null, true), null);
    fixture.reset();
    expectCompilerCall(fixture, publicJsx(fixture.Probe, {}, undefined), null);

    fixture.reset();
    const keyed = publicJsx("view", { key: "keyed" });
    expect(keyed).toMatchObject({ kind: "view", key: "keyed" });
    expect(keyed.props).not.toHaveProperty("key");

    expect(() => publicJsx(fixture.Probe, { key: {} }, "third")).toThrow(
      "key must be a string, number, bigint, or null",
    );

    const legacy = createLegacyElement(
      "view",
      { key: "user-key", label: "legacy" },
      "child",
      "fourth-key",
    );
    expect(legacy).toMatchObject({
      key: "fourth-key",
      props: { key: "user-key", label: "legacy" },
    });
  });
});
