import { describe, expect, it } from "vitest";
import {
  UnsupportedClassError,
  createClassPolicy,
  type ClassClassification,
} from "../src/direct/classes.ts";

const UNSUPPORTED = [
  { token: "bogus", reason: "unknown utility" },
  { token: "mono:nope", reason: "unknown mono utility" },
] as const;

function scripted() {
  const calls: string[] = [];
  const classify = (source: string): ClassClassification => {
    calls.push(source);
    const unsupported = UNSUPPORTED.filter(({ token }) => source.split(" ").includes(token));
    return {
      accepted: source
        .split(" ")
        .filter((token) => !unsupported.some((entry) => entry.token === token))
        .join(" "),
      unsupported,
    };
  };
  return { calls, classify };
}

function logs() {
  const entries: { event: string; fields: Readonly<Record<string, unknown>> }[] = [];
  return {
    entries,
    log: (event: string, fields: Readonly<Record<string, unknown>>) =>
      void entries.push({ event, fields }),
  };
}

describe("class policy", () => {
  it("returns the accepted classes and classifies each distinct source once", () => {
    const { calls, classify } = scripted();
    const policy = createClassPolicy({ classify });
    const context = { component: "Box", element: "view" } as const;
    expect(policy.admit("p-1 bogus", context)).toBe("p-1");
    expect(policy.admit("p-1 bogus", { component: "Text", element: "text" })).toBe("p-1");
    expect(policy.admit("p-2", context)).toBe("p-2");
    expect(calls).toEqual(["p-1 bogus", "p-2"]);
  });

  it("warns once per (token, component) with structured fields", () => {
    const { classify } = scripted();
    const { entries, log } = logs();
    const policy = createClassPolicy({ classify, log });
    const box = { component: "Box", element: "view" } as const;
    policy.admit("p-1 bogus mono:nope", box);
    policy.admit("p-1 bogus mono:nope", box);
    policy.admit("p-2 bogus", box);
    policy.admit("bogus", { component: "Text", element: "text" });
    expect(entries).toEqual([
      {
        event: "sytui.style.unsupported",
        fields: { token: "bogus", component: "Box", element: "view", reason: "unknown utility" },
      },
      {
        event: "sytui.style.unsupported",
        fields: {
          token: "mono:nope",
          component: "Box",
          element: "view",
          reason: "unknown mono utility",
        },
      },
      {
        event: "sytui.style.unsupported",
        fields: { token: "bogus", component: "Text", element: "text", reason: "unknown utility" },
      },
    ]);
  });

  it("does not warn for fully supported sources", () => {
    const { classify } = scripted();
    const { entries, log } = logs();
    createClassPolicy({ classify, log }).admit("p-1", { component: "Box", element: "view" });
    expect(entries).toEqual([]);
  });

  it("throws a typed error naming token, component and reason in strict mode", () => {
    const { classify } = scripted();
    const { entries, log } = logs();
    const policy = createClassPolicy({ classify, strict: true, log });
    const context = { component: "Box", element: "view" } as const;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(() => policy.admit("p-1 bogus", context)).toThrowError(
        expect.objectContaining({
          name: "UnsupportedClassError",
          code: "SYTUI_UNSUPPORTED_CLASS",
          token: "bogus",
          component: "Box",
          reason: "unknown utility",
        }),
      );
    }
    expect(() => policy.admit("bogus", context)).toThrow(UnsupportedClassError);
    expect(policy.admit("p-1", context)).toBe("p-1");
    expect(entries).toEqual([]);
  });
});
