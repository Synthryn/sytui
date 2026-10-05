import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  runCrossLanguageConformance,
  validateCrossLanguageCorpus,
  type CrossLanguageAdapter,
  type CrossLanguageAvailableAdapter,
  type CrossLanguageCorpus,
  type CrossLanguageName,
} from "../src/index.ts";

const corpusUrl = new URL("../../../spec/sytui/cross-language-corpus.json", import.meta.url);
const privateMarker = "dummy-private-marker";

describe("cross-language adapter output boundary", () => {
  it.each([
    [
      "ownKeys traps",
      () =>
        new Proxy(
          {},
          {
            ownKeys: () => {
              throw new Error(privateMarker);
            },
          },
        ),
    ],
    [
      "nested getters",
      (fixture: CrossLanguageCorpus["fixtures"][number]) => {
        const nested: Record<string, unknown> = {};
        Object.defineProperty(nested, "value", {
          enumerable: true,
          get: () => {
            throw new Error(privateMarker);
          },
        });
        return { ...fixture.expected, scene: nested };
      },
    ],
    [
      "array proxy traps",
      (fixture: CrossLanguageCorpus["fixtures"][number]) => ({
        ...fixture.expected,
        events: new Proxy([], {
          get: () => {
            throw new Error(privateMarker);
          },
        }),
      }),
    ],
    ["primitive output", () => 42],
  ])("contains %s and continues with valid siblings", (_name, output) => {
    const report = runReport([
      adapter("rust", "rust"),
      adapter("node", "node", output),
      adapter("go", "go"),
    ]);

    expectAdapter(report.fixtures[0]?.adapters, "node", "failed");
    expectAdapter(report.fixtures[0]?.adapters, "go", "passed");
    expect(
      report.fixtures[0]?.adapters.find((result) => result.adapterId === "node")?.reason,
    ).not.toContain(privateMarker);
  });

  it.each([
    [
      "result ok getter",
      () =>
        Object.defineProperty({}, "ok", {
          get: () => {
            throw new Error(privateMarker);
          },
        }),
    ],
    [
      "result value getter",
      () =>
        Object.defineProperty({ ok: true }, "value", {
          get: () => {
            throw new Error(privateMarker);
          },
        }),
    ],
    [
      "result error getter",
      () =>
        Object.defineProperty({ ok: false }, "error", {
          get: () => {
            throw new Error(privateMarker);
          },
        }),
    ],
    [
      "result error code getter",
      () => {
        const error = Object.defineProperty({}, "code", {
          get: () => {
            throw new Error(privateMarker);
          },
        });
        return { ok: false, error };
      },
    ],
    ["result private error code", () => ({ ok: false, error: { code: privateMarker } })],
  ])("contains %s and continues with valid siblings", (_name, result) => {
    const report = runReport([
      adapter("rust", "rust"),
      adapter("node", "node", () => result()),
      adapter("python", "python"),
    ]);

    expectAdapter(report.fixtures[0]?.adapters, "node", "failed");
    expectAdapter(report.fixtures[0]?.adapters, "python", "passed");
    expect(
      report.fixtures[0]?.adapters.find((entry) => entry.adapterId === "node")?.reason,
    ).not.toContain(privateMarker);
  });

  it.each(["name", "message"] as const)(
    "contains a thrown Error with a hostile %s accessor",
    (property) => {
      const cause = new Error(privateMarker);
      Object.defineProperty(cause, property, {
        configurable: true,
        get: () => {
          throw new Error(privateMarker);
        },
      });

      const report = runReport([
        adapter("rust", "rust"),
        adapter("node", "node", () => {
          throw cause;
        }),
        adapter("go", "go"),
      ]);

      expectAdapter(report.fixtures[0]?.adapters, "node", "failed");
      expectAdapter(report.fixtures[0]?.adapters, "go", "passed");
      expect(
        report.fixtures[0]?.adapters.find((entry) => entry.adapterId === "node")?.reason,
      ).not.toContain(privateMarker);
    },
  );

  it("does not expose an accessor-provided error name", () => {
    const cause = new Error("ordinary adapter failure");
    Object.defineProperty(cause, "name", { get: () => privateMarker });

    const report = runReport([
      adapter("rust", "rust"),
      adapter("node", "node", () => {
        throw cause;
      }),
      adapter("go", "go"),
    ]);

    expectAdapter(report.fixtures[0]?.adapters, "node", "failed");
    expectAdapter(report.fixtures[0]?.adapters, "go", "passed");
    expect(report.fixtures[0]?.adapters.find((entry) => entry.adapterId === "node")).toMatchObject({
      reason: `Error:${"ordinary adapter failure".length}`,
    });
  });

  it("preserves ordinary hashes, result errors, and thrown-error diagnostics", () => {
    const direct = runReport([adapter("rust", "rust"), adapter("node", "node")]);
    const wrapped = runReport([
      adapter("rust", "rust"),
      adapter("node", "node", (fixture) => ({ ok: true, value: fixture.expected })),
    ]);

    expect(wrapped.reportHash).toBe(direct.reportHash);
    expect(wrapped.fixtures[0]?.adapters.map((result) => result.hashes)).toEqual(
      direct.fixtures[0]?.adapters.map((result) => result.hashes),
    );

    const failedResult = runReport([
      adapter("rust", "rust"),
      adapter("node", "node", () => ({ ok: false, error: { code: "SYTUI_SCENARIO_UNAVAILABLE" } })),
    ]);
    expect(
      failedResult.fixtures[0]?.adapters.find((result) => result.adapterId === "node"),
    ).toMatchObject({
      status: "failed",
      reason: "SYTUI_SCENARIO_UNAVAILABLE",
    });

    const thrown = runReport([
      adapter("rust", "rust"),
      adapter("node", "node", () => {
        throw new Error("ordinary adapter failure");
      }),
    ]);
    expect(
      thrown.fixtures[0]?.adapters.find((result) => result.adapterId === "node"),
    ).toMatchObject({
      status: "failed",
      reason: `Error:${"ordinary adapter failure".length}`,
    });
  });
});

function runReport(adapters: readonly CrossLanguageAdapter[]) {
  const corpus = readCorpus();
  const fixture = corpus.fixtures[0];
  if (fixture === undefined) throw new Error("missing cross-language fixture");
  const result = runCrossLanguageConformance(adapters, [fixture], { authority: corpus.authority });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function expectAdapter(
  adapters: readonly { readonly adapterId: string; readonly status: string }[] | undefined,
  adapterId: string,
  status: string,
): void {
  expect(adapters?.find((result) => result.adapterId === adapterId)?.status).toBe(status);
}

function adapter(
  adapterId: string,
  language: CrossLanguageName,
  run: CrossLanguageAvailableAdapter["run"] = (fixture) => fixture.expected,
): CrossLanguageAvailableAdapter {
  return { adapterId, language, available: true, unsupportedFields: [], run };
}

function readCorpus(): CrossLanguageCorpus {
  const parsed = JSON.parse(readFileSync(corpusUrl, "utf8")) as unknown;
  const result = validateCrossLanguageCorpus(parsed);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
