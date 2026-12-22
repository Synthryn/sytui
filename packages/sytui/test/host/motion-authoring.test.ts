import { describe, expect, it } from "vitest";

import { createNativeMotionAuthoring, nativeMotionAuthoring } from "../../src/host/index.ts";

describe("native motion authoring adapter", () => {
  it("passes input through to native compile and freezes the adapter", () => {
    const calls: unknown[] = [];
    const raw = {
      compile(input: unknown): unknown {
        calls.push(input);
        return {
          policy: "full",
          transitions: [],
          keyframes: [],
          animations: [],
          diagnostics: [],
        };
      },
    };
    const adapter = nativeMotionAuthoring(raw);
    const input = { transitions: [{ properties: ["opacity"] }] } as const;

    expect(adapter.compile(input)).toMatchObject({ policy: "full" });
    expect(calls).toEqual([input]);
    expect(Object.isFrozen(adapter)).toBe(true);
  });

  it("rejects a native value without compile", () => {
    expect(() => nativeMotionAuthoring({})).toThrow(
      "the native motion authoring handle has an invalid shape",
    );
  });

  it("admits canonical property references through the loaded native artifact", () => {
    const authoring = createNativeMotionAuthoring({ runtimeVersion: "22.22.1" });
    const result = authoring.compile({
      transitions: [
        {
          properties: [
            { id: 1, name: undefined },
            { id: undefined, name: "opacity" },
          ],
        },
      ],
    });

    expect(result.transitions).toMatchObject([
      {
        properties: [
          { id: 1, name: "width" },
          { id: 140, name: "opacity" },
        ],
      },
    ]);
  });

  it("rejects ambiguous references and numeric canonical value fields at the native boundary", () => {
    const authoring = createNativeMotionAuthoring({ runtimeVersion: "22.22.1" });
    expect(() => {
      void Reflect.apply(authoring.compile, undefined, [
        { transitions: [{ properties: [{ id: 1, name: "opacity" }] }] },
      ]);
    }).toThrow("SYTUI_MOTION_INVALID_VALUE");

    const invalidValues = [
      ["integer", { kind: "integer", value: 1 }],
      ["fixed-point", { kind: "fixed-point", raw: 1, scale: 3 }],
      ["fraction", { kind: "fraction", numerator: 1, denominator: 2 }],
    ];

    for (const [name, value] of invalidValues) {
      expect(() => {
        void Reflect.apply(authoring.compile, undefined, [
          {
            keyframes: [
              {
                name,
                frames: [
                  {
                    offset: 0,
                    declarations: [{ property: "opacity", value }],
                  },
                ],
              },
            ],
          },
        ]);
      }).toThrow("SYTUI_MOTION_INVALID_VALUE");
    }
  });
});
