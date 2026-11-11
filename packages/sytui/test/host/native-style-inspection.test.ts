import { describe, expect, it } from "vitest";

import { fixtureNativeMessages } from "./native-messages-fixture.ts";
import { asNativeBinding } from "../../src/host/native-binding.ts";
import type { NativeSessionHandle } from "../../src/host/native-public-types.ts";
import {
  NativeStyleInspectionUnavailableError,
  readNativeStyleInspection,
  selectNativeStyleInspection,
} from "../../src/host/native-style-inspection-access.ts";
import { NativeStyleInspectionInputError } from "../../src/host/native-style-inspection.ts";
import type { NativeStyleInspectionQuery } from "../../src/host/native-style-inspection-types.ts";

const target = { session: "1", node: "2", generation: "1" };
const query: NativeStyleInspectionQuery = {
  target,
  transaction: "3",
  sessionGeneration: "9",
  sceneRevision: "4",
  rootEpoch: "2",
};
const witness = { transaction: "3", sessionGeneration: "9", sceneRevision: "4", rootEpoch: "2" };
const scalar = { kind: "length", redacted: false, scalar: "fixed" };

const classes = {
  revision: "0.1",
  catalogRevision: "0.20",
  registryRevision: "0.5",
  producer: { transaction: "3", engineRevision: "7", program: "11" },
  properties: [
    {
      property: 4,
      name: "gap",
      family: "flow",
      value: scalar,
      winner: {
        layer: "defaults",
        order: 0,
        isDefault: false,
        origin: "local",
        fallback: false,
        tokenSource: false,
        declarationIndex: 0,
        programSource: { kind: "local", declarationIndex: 0 },
      },
      degradation: {
        category: "cell",
        rich: "cell",
        cell: "direct",
        capability: "none",
        reasonCode: "direct-cell",
        reasonText: "rendered directly",
      },
    },
  ],
  diagnostics: [{ code: "cycle", property: null }],
  truncated: false,
};
const assignments = {
  entries: [
    {
      target: "gap",
      cause: "computed",
      known: true,
      value: scalar,
      contributors: [4],
      contributorCount: 1,
    },
    {
      target: "shadow",
      cause: "unknown",
      known: false,
      value: scalar,
      contributors: [],
      contributorCount: 0,
    },
  ],
  truncated: false,
};
const merge = {
  entries: [{ name: "gap", source: "class", valueKind: "integer" }],
  truncated: false,
};
const variants = {
  tokens: [{ ordinal: 0, active: true, code: "local", reasonCode: null, predicateCount: 0 }],
  truncated: false,
};

function available(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: "available",
    refusal: null,
    witness,
    target,
    classes,
    classesRefusal: null,
    assignments,
    assignmentsRefusal: null,
    merge,
    mergeRefusal: null,
    variants,
    variantsRefusal: null,
    ...overrides,
  };
}

function refused(
  refusal: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    status: "refused",
    refusal,
    witness: null,
    target,
    classes: null,
    classesRefusal: null,
    assignments: null,
    assignmentsRefusal: null,
    merge: null,
    mergeRefusal: null,
    variants: null,
    variantsRefusal: null,
    ...overrides,
  };
}

interface Calls {
  readonly selected: unknown[];
  readonly read: unknown[];
}

function session(
  reader: (query: unknown) => unknown,
  calls: Calls = { selected: [], read: [] },
  exportsInspection = true,
): NativeSessionHandle {
  const base: Record<string, unknown> = {
    dispose: () => undefined,
    isDisposed: () => false,
    commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
    drainEvents: () => [],
    pendingEvents: () => 0,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
  };
  if (exportsInspection) {
    base.selectStyleInspection = (selection: unknown) => void calls.selected.push(selection);
    base.readStyleInspection = (request: unknown) => {
      calls.read.push(request);
      return reader(request);
    };
  }
  return asNativeBinding(
    {
      NativeSession: class NativeSession {
        readonly #methods = base;

        constructor() {
          Object.assign(this, this.#methods);
        }
      },
      nativeMessages: fixtureNativeMessages,
      create: () => base,
    },
    `native-style-inspection-${Math.random().toString(16).slice(2)}`,
  ).create();
}

function readStyleInspection(
  handle: NativeSessionHandle,
): NonNullable<NativeSessionHandle["readStyleInspection"]> {
  if (handle.readStyleInspection === undefined) throw new Error("read export was not installed");
  return handle.readStyleInspection;
}

describe("native style inspection adapter", () => {
  it("round-trips an available read and freezes the result", () => {
    const calls: Calls = { selected: [], read: [] };
    const handle = session(() => available(), calls);
    selectNativeStyleInspection(handle, target);
    const result = readNativeStyleInspection(handle, query);
    expect(result.status).toBe("available");
    expect(result.classes?.properties[0]?.winner.programSource).toEqual({
      kind: "local",
      declarationIndex: 0,
    });
    expect(result.assignments?.entries.map((entry) => entry.known)).toEqual([true, false]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(calls.selected).toEqual([target]);
    expect(calls.read).toEqual([query]);
    selectNativeStyleInspection(handle, null);
    expect(calls.selected.at(-1)).toBeNull();
  });

  it("maps every explicit refusal without data", () => {
    for (const reason of [
      "closed",
      "unselected",
      "foreign-target",
      "stale-target",
      "unknown-target",
      "output-unproven",
      "unpublished",
      "evicted",
      "stale-witness",
    ]) {
      const handle = session(() => refused(reason));
      const result = readNativeStyleInspection(handle, query);
      expect(result).toMatchObject({ status: "refused", refusal: reason, classes: null });
    }
    expect(() =>
      readNativeStyleInspection(
        session(() => refused("nope")),
        query,
      ),
    ).toThrow(/SYTUI_NATIVE_ARTIFACT_INVALID/u);
  });

  it("keeps per-component refusals next to the components that survived", () => {
    const handle = session(() =>
      available({
        classes: null,
        classesRefusal: "limit-exceeded",
        merge: null,
        mergeRefusal: "unavailable",
      }),
    );
    const result = readNativeStyleInspection(handle, query);
    expect([result.classesRefusal, result.mergeRefusal]).toEqual(["limit-exceeded", "unavailable"]);
    expect(result.assignments).not.toBeNull();
  });

  it.each([
    ["available without a witness", available({ witness: null })],
    ["available with a refusal", available({ refusal: "closed" })],
    [
      "available with no component",
      available({
        classes: null,
        assignments: null,
        merge: null,
        variants: null,
        classesRefusal: "unavailable",
        assignmentsRefusal: "unavailable",
        mergeRefusal: "unavailable",
        variantsRefusal: "unavailable",
      }),
    ],
    ["a component that is both data and refusal", available({ mergeRefusal: "unavailable" })],
    ["a component that is neither", available({ merge: null })],
    ["refused with data", refused("closed", { classes })],
    ["refused with a witness", refused("closed", { witness })],
    ["a different publication", available({ witness: { ...witness, transaction: "4" } })],
    ["a different target", available({ target: { ...target, node: "3" } })],
    ["a non-decimal id", available({ witness: { ...witness, rootEpoch: "0x2" } })],
    ["an unknown status", { ...available(), status: "maybe" }],
    [
      "an unknown cause",
      available({
        assignments: { ...assignments, entries: [{ ...assignments.entries[0], cause: "guess" }] },
      }),
    ],
    [
      "too many contributors",
      available({
        assignments: {
          ...assignments,
          entries: [{ ...assignments.entries[0], contributors: [1, 2, 3, 4], contributorCount: 4 }],
        },
      }),
    ],
    [
      "a count below its summaries",
      available({
        assignments: {
          ...assignments,
          entries: [{ ...assignments.entries[0], contributors: [1, 2], contributorCount: 1 }],
        },
      }),
    ],
    [
      "an unknown assignment with contributors",
      available({
        assignments: {
          ...assignments,
          entries: [{ ...assignments.entries[1], contributorCount: 1 }],
        },
      }),
    ],
    [
      "an oversized property list",
      available({
        classes: {
          ...classes,
          properties: Array.from({ length: 513 }, () => classes.properties[0]),
        },
      }),
    ],
    [
      "an oversized name",
      available({ merge: { ...merge, entries: [{ ...merge.entries[0], name: "x".repeat(129) }] } }),
    ],
    [
      "an unknown merge source",
      available({ merge: { ...merge, entries: [{ ...merge.entries[0], source: "both" }] } }),
    ],
    [
      "an oversized variant list",
      available({
        variants: { ...variants, tokens: Array.from({ length: 257 }, () => variants.tokens[0]) },
      }),
    ],
    ["a non-object", "available"],
  ])("rejects %s", (_name, payload) => {
    const handle = session(() => payload);
    expect(() => readNativeStyleInspection(handle, query)).toThrow(
      /SYTUI_NATIVE_ARTIFACT_INVALID/u,
    );
  });

  it("validates caller input before the binding is reached", () => {
    const calls: Calls = { selected: [], read: [] };
    const handle = session(() => available(), calls);
    for (const bad of [
      { ...query, transaction: "0" },
      { ...query, transaction: "03" },
      { ...query, rootEpoch: "-1" },
      { ...query, sceneRevision: "18446744073709551616" },
      { ...query, target: { ...target, node: "" } },
      { ...query, target: { ...target, generation: "0" } },
    ]) {
      expect(() => readNativeStyleInspection(handle, bad)).toThrow(NativeStyleInspectionInputError);
    }
    expect(() => selectNativeStyleInspection(handle, { ...target, node: "x" })).toThrow(
      NativeStyleInspectionInputError,
    );
    expect(calls).toEqual({ selected: [], read: [] });
  });

  it("gives an old artifact a stable rebuild remedy instead of a silent fallback", () => {
    const old = session(() => available(), undefined, false);
    expect(old.readStyleInspection).toBeUndefined();
    for (const act of [
      () => selectNativeStyleInspection(old, target),
      () => readNativeStyleInspection(old, query),
    ]) {
      expect(act).toThrow(NativeStyleInspectionUnavailableError);
      expect(act).toThrow(/rebuild or reinstall the native artifact/u);
    }
  });

  it("refuses a foreign receiver", () => {
    const handle = session(() => available());
    expect(() => Reflect.apply(readStyleInspection(handle), {}, [query])).toThrow(
      "native session method called with an invalid receiver",
    );
  });
});
