import { at } from "../src/runtime/indexed.ts";
/** @jsxImportSource @synthryn/sytui */
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createClassPolicy, type DirectCommit } from "../src/react/index.ts";
import {
  createNativeTestHarness,
  type NativeTestDrain,
} from "./support/conformance/native-harness.ts";
import { createVirtualScreen } from "./host/virtual-screen.ts";
import { createHarness, decode } from "./react/direct-helpers.ts";
import { inlineStyleOf } from "../src/react/direct/props.ts";
import { createTailwindCompiler } from "../src/tailwind/compiler.ts";
import {
  decodeProgramRecord,
  encodeProgramRecord,
  type ProgramRecord,
} from "../src/tailwind/contract.ts";

function required<Value>(value: Value | null | undefined): Value {
  if (value === undefined || value === null) throw new Error("missing inline style evidence");
  return value;
}

function registered(commit: DirectCommit): ProgramRecord[] {
  const records: ProgramRecord[] = [];
  for (const op of decode(commit)) {
    if (op.kind === "register-programs") records.push(...op.programs.map(decodeProgramRecord));
  }
  return records;
}

function diagnosticsOf(drain: NativeTestDrain) {
  const diagnostics = [];
  for (const commit of drain.commits) diagnostics.push(...(commit.styleDiagnostics ?? []));
  return diagnostics;
}

describe("direct inline styles", () => {
  it("converts React numeric conventions and preserves custom properties without parsing CSS text", () => {
    expect(
      JSON.parse(
        inlineStyleOf({
          style: {
            paddingLeft: 8,
            backgroundColor: "red",
            opacity: 0.5,
            flexGrow: 2,
            lineHeight: 1.5,
            marginTop: 0,
            WebkitLineClamp: 2,
            msFlexGrow: 1,
            "--My-Size": 3,
            display: null,
            color: false,
          },
        }),
      ),
    ).toEqual([
      { property: "padding-left", value: "8px" },
      { property: "background-color", value: "red" },
      { property: "opacity", value: "0.5" },
      { property: "flex-grow", value: "2" },
      { property: "line-height", value: "1.5" },
      { property: "margin-top", value: "0" },
      { property: "-webkit-line-clamp", value: "2" },
      { property: "-ms-flex-grow", value: "1" },
      { property: "--My-Size", value: "3" },
    ]);
    expect(() => inlineStyleOf({ style: "color:red" })).toThrow("style must be an object");
    expect(() => inlineStyleOf({ style: [] })).toThrow("style must be an object");
    expect(() => inlineStyleOf({ style: { width: NaN } })).toThrow("finite number");
    expect(() => inlineStyleOf({ style: { width: {} } })).toThrow("text or a finite number");
    expect(() => inlineStyleOf({ style: { "bad name": 1 } })).toThrow("CSS identifier");
    expect(inlineStyleOf({ style: {} })).toBe("");
  });

  it("renders inline padding and red above blue classes, updates, removes and retires inline programs", async () => {
    const compiler = await createTailwindCompiler();
    const policy = createClassPolicy({ compiler, encode: encodeProgramRecord });
    const h = createHarness({ classPolicy: policy });
    const native = createNativeTestHarness({ viewport: { columns: 20, rows: 4 } });
    const render = async (style?: { paddingLeft: number; backgroundColor: string }) => {
      h.root.render(
        <div className="bg-blue-500" style={style}>
          <span id="label">inline</span>
        </div>,
      );
      const commit = required(h.take());
      expect(
        native.commit({
          bytes: commit.encoded,
          context: {
            sessionGeneration: "1",
            sceneRevision: String(commit.revision),
            rootEpoch: "1",
            columns: 20,
            rows: 4,
            frame: "inline",
            colorDepth: "truecolor",
            noColor: false,
          },
        }).accepted,
      ).toBe(true);
      const drain = await native.flush();
      const screen = createVirtualScreen(20, 4);
      screen.apply(drain.output);
      expect(h.errors).toEqual([]);
      return { commit, drain, frame: screen.snapshot() };
    };
    try {
      const initial = await render({ paddingLeft: 8, backgroundColor: "red" });
      expect(initial.frame.rows[0]).toBe(" inline             ");
      expect(at(initial.frame.cells, 0)[1]).toMatchObject({
        text: "i",
        background: "rgb(255,0,0)",
      });
      const records = registered(initial.commit);
      expect(records.filter((record) => record.origin === "inline")).toHaveLength(2);
      const label = required(initial.commit.handles.get("label"));
      const updated = await render({ paddingLeft: 16, backgroundColor: "lime" });
      expect(updated.commit.handles.get("label")).toEqual(label);
      expect(updated.frame.rows[0]).toBe("  inline            ");
      expect(at(updated.frame.cells, 0)[2]).toMatchObject({
        text: "i",
        background: "rgb(0,255,0)",
      });
      expect(decode(updated.commit).some((op) => op.kind === "retire-programs")).toBe(true);
      const removed = await render();
      expect(removed.frame.rows[0]).toBe("inline              ");
      expect(at(at(removed.frame.cells, 0), 0).background).not.toBe("rgb(0,255,0)");
      expect(decode(removed.commit).some((op) => op.kind === "retire-programs")).toBe(true);
    } finally {
      h.root.unmount();
      native.dispose();
    }
  });

  it("resolves inline custom properties across programs and diagnoses an unsupported key once", async () => {
    const compiler = await createTailwindCompiler();
    const warnings: Readonly<Record<string, unknown>>[] = [];
    const h = createHarness({
      classPolicy: createClassPolicy({
        compiler,
        encode: encodeProgramRecord,
        log: (_event, fields) => void warnings.push(fields),
      }),
    });
    const native = createNativeTestHarness({ viewport: { columns: 20, rows: 4 } });
    let lastFrame = createVirtualScreen(20, 4);
    try {
      for (const paddingLeft of [8, 16]) {
        h.root.render(
          createElement(
            "view",
            {
              style: {
                "--Brand": "red",
                backgroundColor: "var(--Brand)",
                paddingLeft,
                touchAction: "none",
              },
            },
            createElement("text", null, "styled"),
          ),
        );
        const commit = required(h.take());
        native.commit({
          bytes: commit.encoded,
          context: {
            sessionGeneration: "1",
            sceneRevision: String(commit.revision),
            rootEpoch: "1",
            columns: 20,
            rows: 4,
            frame: "inline-diagnostics",
            colorDepth: "truecolor",
            noColor: false,
          },
        });
        const drain = await native.flush();
        h.root.reportStyleDiagnostics(diagnosticsOf(drain));
        lastFrame = createVirtualScreen(20, 4);
        lastFrame.apply(drain.output);
      }
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({
        token: "style.touch-action",
        property: "touch-action",
        component: "view",
      });
      expect(at(lastFrame.snapshot().cells, 0)[2]).toMatchObject({
        text: "s",
        background: "rgb(255,0,0)",
      });
    } finally {
      h.root.unmount();
      native.dispose();
    }
  });
});
