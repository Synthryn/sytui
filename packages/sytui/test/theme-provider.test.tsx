import { createElement as h, useEffect, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createDirectRoot, type DirectRoot } from "../src/react/index.ts";

import {
  createThemeScopeHost,
  normalizeThemeVariables,
  ThemeProvider,
  ThemeScopeHostContext,
  themeVariablesSignature,
  useThemeScope,
  type ThemeScopeContextValue,
  type ThemeScopeHost,
  type ThemeScopeUpdate,
} from "../src/theme-provider/index.ts";
import { eventually } from "./support/eventually.ts";

const failures: unknown[] = [];

function createRoot(): DirectRoot {
  let node = 1n;
  let transaction = 1n;
  return createDirectRoot({
    nodeAllocator: { next: () => ({ session: 1n, node: node++, generation: 1n }) },
    transactionAllocator: { allocate: () => transaction++ },
    onError: (error) => {
      failures.push(error);
    },
  });
}

interface Recorder {
  readonly host: ThemeScopeHost;
  readonly applied: ThemeScopeUpdate[];
  readonly released: number[];
}

function recorder(): Recorder {
  const applied: ThemeScopeUpdate[] = [];
  const released: number[] = [];
  const host = createThemeScopeHost({
    apply: (update) => applied.push(update),
    release: (scopeId) => released.push(scopeId),
  });
  return { host, applied, released };
}

interface ChildProbe {
  mounts: number;
  unmounts: number;
  renders: number;
  scope: ThemeScopeContextValue | null;
}

function Child({
  probe,
  name,
}: {
  readonly probe: ChildProbe;
  readonly name?: string;
}): ReactElement {
  probe.renders += 1;
  probe.scope = useThemeScope();
  useEffect(() => {
    probe.mounts += 1;
    return () => {
      probe.unmounts += 1;
    };
  }, [probe]);
  return h("text", null, name ?? "child");
}

function newProbe(): ChildProbe {
  return { mounts: 0, unmounts: 0, renders: 0, scope: null };
}

describe("ThemeProvider", () => {
  it("keeps one native scope identity and never remounts children when values change", () => {
    const { host, applied, released } = recorder();
    const child = newProbe();
    const root = createRoot();
    const render = (variables: Record<string, string>): void =>
      root.render(
        h(
          ThemeScopeHostContext.Provider,
          { value: host },
          h(ThemeProvider, { theme: variables }, h(Child, { probe: child })),
        ),
      );
    try {
      render({ "--color-bg": "red" });
      const scopeId = applied[0]?.scopeId;
      expect(scopeId).toBe(1);
      expect(applied).toEqual([
        { scopeId: 1, parentScopeId: 0, variables: { "--color-bg": "red" } },
      ]);
      expect(child.scope?.scopeId).toBe(1);

      render({ "--color-bg": "blue", "--gap": "2" });
      render({ "--color-bg": "green" });
      expect(applied.map((update) => update.scopeId)).toEqual([1, 1, 1]);
      expect(applied.map((update) => update.variables["--color-bg"])).toEqual([
        "red",
        "blue",
        "green",
      ]);
      expect(child.mounts).toBe(1);
      expect(child.unmounts).toBe(0);
      expect(released).toEqual([]);

      // Equal contents (even from a new object, in any key order) do not re-apply.
      render({ "--color-bg": "green" });
      expect(applied).toHaveLength(3);
    } finally {
      root.unmount();
    }
    expect(released).toEqual([1]);
    expect(child.unmounts).toBe(1);
  });

  it("applies parents before children, reports the parent scope and releases children first", () => {
    const { host, applied, released } = recorder();
    const inner = newProbe();
    const root = createRoot();
    try {
      root.render(
        h(
          ThemeProvider,
          { host, theme: { "--a": "1" } },
          h(ThemeProvider, { host, theme: { "--a": "2" } }, h(Child, { probe: inner })),
          h(ThemeProvider, { host, theme: { "--b": "3" } }, h(Child, { probe: newProbe() })),
        ),
      );
      expect(applied.map((update) => [update.scopeId, update.parentScopeId])).toEqual([
        [1, 0],
        [2, 1],
        [3, 1],
      ]);
      expect(inner.scope?.scopeId).toBe(2);
    } finally {
      root.unmount();
    }
    expect(released.indexOf(2)).toBeLessThan(released.indexOf(1));
    expect(released.indexOf(3)).toBeLessThan(released.indexOf(1));
    expect(released.toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("setTheme overrides props in place and null restores them without remounting", async () => {
    const { host, applied } = recorder();
    const child = newProbe();
    const root = createRoot();
    try {
      root.render(
        h(
          ThemeProvider,
          { host, theme: { "--accent": "red", "--keep": "k" } },
          h(Child, { probe: child }),
        ),
      );
      child.scope?.setTheme({ "--accent": "teal" });
      await eventually(() => expect(applied).toHaveLength(2));
      child.scope?.setTheme(null);
      await eventually(() => expect(applied).toHaveLength(3));
      expect(applied.map((update) => update.variables["--accent"])).toEqual(["red", "teal", "red"]);
      expect(applied.every((update) => update.scopeId === 1)).toBe(true);
      expect(applied[1]?.variables["--keep"]).toBe("k");
      expect(child.mounts).toBe(1);
      expect(child.unmounts).toBe(0);
    } finally {
      root.unmount();
    }
  });

  it("gives sibling providers distinct identities", () => {
    const { host, applied } = recorder();
    const root = createRoot();
    try {
      root.render([
        h(ThemeProvider, { host, theme: {}, key: "a" }, h("text", null, "a")),
        h(ThemeProvider, { host, theme: {}, key: "b" }, h("text", null, "b")),
      ]);
      expect(applied.map((update) => update.scopeId)).toEqual([1, 2]);
      expect(applied.every((update) => update.parentScopeId === 0)).toBe(true);
    } finally {
      root.unmount();
    }
  });
});

describe("theme variable normalization", () => {
  it("sorts keys and gives equal maps equal signatures", () => {
    const first = normalizeThemeVariables({ "--b": "2", "--a": "1" });
    const second = normalizeThemeVariables({ "--a": "1", "--b": "2" });
    expect(Object.keys(first)).toEqual(["--a", "--b"]);
    expect(themeVariablesSignature(first)).toBe(themeVariablesSignature(second));
    expect(themeVariablesSignature(first)).not.toBe(
      themeVariablesSignature(normalizeThemeVariables({ "--a": "1", "--b": "3" })),
    );
  });

  it("rejects malformed names and values and oversized maps like the native store", () => {
    for (const name of [
      "color",
      "--",
      "--a b",
      "--a(",
      "--a)",
      "--a,b",
      "--a\n",
      `--${"x".repeat(127)}`,
    ]) {
      expect(() => normalizeThemeVariables({ [name]: "v" }), JSON.stringify(name)).toThrow(
        TypeError,
      );
    }
    expect(() => normalizeThemeVariables({ "--a": "x\0y" })).toThrow(TypeError);
    expect(() => normalizeThemeVariables({ "--a": "x".repeat(8193) })).toThrow(RangeError);
    expect(() => normalizeThemeVariables({ "--a": "é".repeat(4097) })).toThrow(RangeError);
    expect(normalizeThemeVariables({ "--a": "é".repeat(4096) })["--a"]).toHaveLength(4096);
    const many = Object.fromEntries(
      Array.from({ length: 513 }, (_, index) => [`--v${index}`, "x"]),
    );
    expect(() => normalizeThemeVariables(many)).toThrow(RangeError);
    expect(Object.keys(normalizeThemeVariables({ [`--${"x".repeat(126)}`]: "v" }))).toHaveLength(1);
  });

  it("fails a provider that has no host", () => {
    const root = createRoot();
    try {
      root.render(h(ThemeProvider, { theme: {} }, h("text", null, "x")));
      expect(String(failures.pop())).toMatch(/host/);
    } finally {
      root.unmount();
    }
  });
});
