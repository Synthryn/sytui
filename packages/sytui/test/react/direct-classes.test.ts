import { describe, expect, it } from "vitest";
import { UnsupportedClassError, createClassPolicy } from "../../src/react/direct/classes.ts";
import { encodeScripted as encode, scriptedCompiler } from "./direct-helpers.ts";

function logs() {
  const entries: { event: string; fields: Readonly<Record<string, unknown>> }[] = [];
  return {
    entries,
    log: (event: string, fields: Readonly<Record<string, unknown>>) =>
      void entries.push({ event, fields }),
  };
}

const box = { component: "Box", element: "view", owner: "App > Box" } as const;

describe("class policy", () => {
  it("admits the program ids of the supported tokens and registers each packet once", () => {
    const { compiler, id } = scriptedCompiler();
    const policy = createClassPolicy({ compiler, encode });
    expect(policy.admit("p-1 bogus", box)).toEqual([id("p-1")]);
    expect(policy.admit("p-1 p-2", { component: "Text", element: "text", owner: "" })).toEqual([
      id("p-1"),
      id("p-2"),
    ]);
    const flush = policy.flush();
    expect(flush.register).toEqual([
      {
        kind: "register-programs",
        programs: [
          encode({ programId: 1, candidate: "p-1" }),
          encode({ programId: 2, candidate: "p-2" }),
        ],
      },
    ]);
    expect(policy.flush().register).toEqual([]);
  });

  it("logs a picture that did not decode, even in strict mode", () => {
    const { compiler } = scriptedCompiler();
    const { entries, log } = logs();
    const policy = createClassPolicy({ compiler, encode, log, strict: true });
    const problem = { code: "SYTUI_IMAGE_DECODE_FAILED", reason: "bad", remedy: "fix" };
    policy.report({ token: "image 7", ...problem }, box);
    expect(entries).toEqual([{ event: "sytui.image.failed", fields: { ...problem, ...box } }]);
  });

  it("pins sources in the compiler until released", () => {
    const { compiler, retained, released } = scriptedCompiler();
    const policy = createClassPolicy({ compiler, encode });
    policy.admit("p-1", box);
    policy.release("p-1");
    expect({ retained, released }).toEqual({ retained: ["p-1"], released: ["p-1"] });
  });

  it("shares inline programs until the last node releases them, then retires them", () => {
    const { compiler } = scriptedCompiler();
    const policy = createClassPolicy({ compiler, encode });
    const source = '[{"property":"padding-left","value":"8px"}]';
    const ids = policy.admitInline(source, box);
    expect(policy.admitInline(source, box)).toEqual(ids);
    expect(policy.flush().register).toHaveLength(1);
    policy.releaseInline(source);
    expect(policy.flush().retire).toEqual([]);
    policy.releaseInline(source);
    expect(policy.flush().retire).toEqual([{ kind: "retire-programs", programIds: ids }]);
  });

  it("registers a program released within its first commit, so an attach of that commit resolves", () => {
    const { compiler } = scriptedCompiler();
    const policy = createClassPolicy({ compiler, encode });
    const source = '[{"property":"padding-left","value":"8px"}]';
    const ids = policy.admitInline(source, box);
    policy.releaseInline(source);
    const flush = policy.flush();
    expect(flush.register).toHaveLength(1);
    expect(flush.retire).toEqual([{ kind: "retire-programs", programIds: ids }]);
  });

  it("keeps a program registered when it is admitted again before the flush that retires it", () => {
    const { compiler } = scriptedCompiler();
    const policy = createClassPolicy({ compiler, encode });
    const source = '[{"property":"padding-left","value":"8px"}]';
    policy.admitInline(source, box);
    policy.flush();
    policy.releaseInline(source);
    policy.admitInline(source, box);
    expect(policy.flush().retire).toEqual([]);
  });

  it("retires more programs than one operation holds in several operations", () => {
    const { compiler } = scriptedCompiler();
    const policy = createClassPolicy({ compiler, encode });
    const sources = Array.from(
      { length: 600 },
      (_, index) => `[{"property":"padding-left","value":"${String(index + 1)}px"}]`,
    );
    const ids = sources.flatMap((source) => policy.admitInline(source, box));
    policy.flush();
    for (const source of sources) policy.releaseInline(source);
    const { retire } = policy.flush();
    const retired = retire.flatMap((operation) =>
      operation.kind === "retire-programs" ? [operation.programIds] : [],
    );
    expect(retired.map((chunk) => chunk.length)).toEqual([256, 256, 88]);
    expect(retired.flat().toSorted((a, b) => a - b)).toEqual(ids.toSorted((a, b) => a - b));
  });

  it("warns once per (token, component) with structured fields", () => {
    const { compiler } = scriptedCompiler();
    const { entries, log } = logs();
    const policy = createClassPolicy({ compiler, encode, log });
    policy.admit("p-1 bogus mono:nope", box);
    policy.admit("p-1 bogus mono:nope", box);
    policy.admit("p-2 bogus", box);
    policy.admit("bogus", { component: "Text", element: "text", owner: "" });
    expect(
      entries.map(({ event, fields }) => [
        event,
        fields.token,
        fields.component,
        fields.element,
        fields.code,
        typeof fields.remedy,
      ]),
    ).toEqual([
      ["sytui.style.unsupported", "bogus", "Box", "view", "SYTUI_STYLE_UNKNOWN_CLASS", "string"],
      [
        "sytui.style.unsupported",
        "mono:nope",
        "Box",
        "view",
        "SYTUI_STYLE_UNSUPPORTED_CLASS",
        "string",
      ],
      ["sytui.style.unsupported", "bogus", "Text", "text", "SYTUI_STYLE_UNKNOWN_CLASS", "string"],
    ]);
    expect(entries[1]?.fields.reason).toBe("unknown mono utility");
  });

  it("does not warn for fully supported sources or group/peer markers", () => {
    const { compiler } = scriptedCompiler();
    const { entries, log } = logs();
    const policy = createClassPolicy({ compiler, encode, log });
    policy.admit("p-1", box);
    expect(entries).toEqual([]);
  });

  it("throws a typed error naming token, component and reason in strict mode before retaining", () => {
    const { compiler, retained } = scriptedCompiler();
    const { entries, log } = logs();
    const policy = createClassPolicy({ compiler, encode, strict: true, log });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(() => policy.admit("p-1 mono:nope", box)).toThrowError(
        expect.objectContaining({
          name: "UnsupportedClassError",
          code: "SYTUI_STYLE_UNSUPPORTED_CLASS",
          token: "mono:nope",
          component: "Box",
          reason: "unknown mono utility",
        }),
      );
    }
    expect(() => policy.admit("bogus", box)).toThrow(UnsupportedClassError);
    expect(policy.admit("p-1", box)).toHaveLength(1);
    expect(retained).toEqual(["p-1"]);
    expect(entries).toEqual([]);
  });

  it("moves every node of a source whose programs changed when a later node was admitted", () => {
    const { compiler: base } = scriptedCompiler();
    let rebuilt = false;
    const retired: number[] = [];
    const compiler = {
      ...base,
      // A rebuilt sheet gives a class that came prepared from a snapshot programs of its own.
      compileClasses: (source: string) => {
        const result = base.compileClasses(source);
        if (!rebuilt) return result;
        const records = result.records.map((record) => ({
          ...record,
          programId: record.programId + 100,
        }));
        return { ...result, records, generation: result.generation + 1 };
      },
      takeRetired: () => retired.splice(0),
    };
    const policy = createClassPolicy({ compiler, encode });
    const first = policy.admit("p-1", box);
    policy.flush();
    rebuilt = true;
    retired.push(...first);
    expect(policy.admit("p-1", box)).not.toEqual(first);
    const flush = policy.flush();
    // The first node is attached to the retired program until it is moved.
    expect(flush.retire).toEqual([{ kind: "retire-programs", programIds: first }]);
    expect([...flush.changed]).toEqual(["p-1"]);
  });

  it("repaints a retained source when the compiler learns a class it first left out", () => {
    const { compiler: base, id } = scriptedCompiler();
    let learned = false;
    const listeners: (() => void)[] = [];
    const woken: string[] = [];
    const compiler = {
      ...base,
      // `slow` is the class a background build has not resolved yet; `quiet` is truly unknown.
      compileClasses: (source: string) => {
        const result = base.compileClasses(source.replace("slow", learned ? "slow" : ""));
        return learned ? result : { ...result, unknown: [] };
      },
      onChange: (listener: () => void) => void listeners.push(listener),
    };
    const { entries, log } = logs();
    const policy = createClassPolicy({
      compiler,
      encode,
      log,
      requestFrame: () => void woken.push("frame"),
    });
    expect(policy.admit("p-1 slow bogus", box)).toEqual([id("p-1")]);
    expect(policy.flush().changed.size).toBe(0);
    expect(policy.dirty).toBe(false);
    learned = true;
    for (const listener of listeners) listener();
    expect(woken).toEqual(["frame"]);
    expect(policy.dirty).toBe(true);
    const flush = policy.flush();
    expect([...flush.changed]).toEqual(["p-1 slow bogus"]);
    expect(flush.register).toEqual([
      {
        kind: "register-programs",
        programs: [encode({ programId: id("slow"), candidate: "slow" })],
      },
    ]);
    expect(policy.dirty).toBe(false);
    expect(entries.map((entry) => entry.fields.token)).toEqual(["bogus"]);
  });
});
