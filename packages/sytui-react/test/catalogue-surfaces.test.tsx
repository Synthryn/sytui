import { cloneElement, StrictMode, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import {
  lowerSemanticTreeWithMetadata,
  resolveViewportElement,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import * as Native from "@sytui/ui";
import * as UI from "@sytui/react";
import type { SceneSnapshot } from "@sytui/spec";
import { TranscriptController, AgentStreamController } from "@sytui/controllers";
import { DEFAULT_THEME } from "../../sytui-core/src/index.ts";

const question = {
  id: "plan",
  questions: [
    { header: "Plan", question: "Choose", options: [{ label: "safe", description: "Safe plan" }] },
  ],
};
const cases: readonly [string, ReactElement, UIElement][] = [
  [
    "Avatar",
    <UI.Avatar initials="AB" status="online" />,
    Native.Avatar({ initials: "AB", status: "online" }),
  ],
  [
    "Image",
    <UI.Image alt="Diagram" bounds={{ columns: 8, rows: 4 }} />,
    Native.Image({ alt: "Diagram", bounds: { columns: 8, rows: 4 } }),
  ],
  [
    "Media",
    <UI.Media alt="Diagram" bounds={{ columns: 8, rows: 4 }} />,
    Native.Media({ alt: "Diagram", bounds: { columns: 8, rows: 4 } }),
  ],
  [
    "Chart",
    <UI.Chart points={[{ id: "a", label: "a", value: 3 }]} />,
    Native.Chart({ points: [{ id: "a", label: "a", value: 3 }] }),
  ],
  [
    "Sparkline",
    <UI.Sparkline values={[1, Number.NaN, 3]} />,
    Native.Sparkline({ values: [1, Number.NaN, 3] }),
  ],
  [
    "TerminalSurface",
    <UI.TerminalSurface state="loading" />,
    Native.TerminalSurface({ state: "loading" }),
  ],
  ["Inspector", <UI.Inspector items={[]} />, Native.Inspector({ items: [] })],
  [
    "LogViewer",
    <UI.LogViewer lines={["first", "second"]} />,
    Native.LogViewer({ lines: ["first", "second"] }),
  ],
  [
    "Transcript",
    <UI.Transcript records={[{ id: "a", text: "hello" }]} />,
    Native.Transcript({ records: [{ id: "a", text: "hello" }] }),
  ],
  ["ProcessView", <UI.ProcessView />, Native.ProcessView({})],
  ["AgentStream", <UI.AgentStream />, Native.AgentStream({})],
  ["StructuredToolParts", <UI.StructuredToolParts />, Native.StructuredToolParts({})],
  ["ApprovalQueue", <UI.ApprovalQueue />, Native.ApprovalQueue({})],
  [
    "QuestionQueue",
    <UI.QuestionQueue pending={[question]} />,
    Native.QuestionQueue({ pending: [question] }),
  ],
  [
    "PromptCompletion",
    <UI.PromptCompletion open items={[{ id: "a", label: "Alpha" }]} />,
    Native.PromptCompletion({ open: true, items: [{ id: "a", label: "Alpha" }] }),
  ],
  [
    "PromptHistory",
    <UI.PromptHistory open entries={[{ id: "a", value: "prior" }]} />,
    Native.PromptHistory({ open: true, entries: [{ id: "a", value: "prior" }] }),
  ],
  [
    "PromptTools",
    <UI.PromptTools completion={{ items: [] }} />,
    Native.PromptTools({ completion: { items: [] } }),
  ],
  [
    "CompactActions",
    <UI.CompactActions expanded items={[{ id: "run", label: "Run", commandId: "run" }]} />,
    Native.CompactActions({
      expanded: true,
      items: [{ id: "run", label: "Run", commandId: "run" }],
    }),
  ],
  [
    "ThemePicker",
    <UI.ThemePicker
      themes={[{ id: "default", label: "Default", theme: DEFAULT_THEME }]}
      showPreview={false}
    />,
    Native.ThemePicker({
      themes: [{ id: "default", label: "Default", theme: DEFAULT_THEME }],
      showPreview: false,
    }),
  ],
];

function content(element: UIElement): unknown {
  return { kind: element.kind, props: element.props, children: element.children.map(content) };
}
function first(element: UIElement): UIElement {
  const child = element.children[0];
  if (child === undefined) throw new Error("missing catalogue root");
  return child;
}
function lower(element: UIElement, focusedNodeId: bigint | null = null): SceneSnapshot {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.scene;
}
function noCallbacks(element: UIElement): void {
  for (const value of Object.values(element.props)) expect(typeof value).not.toBe("function");
  element.children.forEach(noCallbacks);
}

describe("React native media and agent bindings", () => {
  it.each(cases)(
    "preserves %s native output at wide and narrow viewports",
    (_name, react, native) => {
      const root = UI.createRoot();
      try {
        root.render(react);
        for (const columns of [20, 80]) {
          const context = { viewport: { columns, rows: 24 } };
          expect(content(resolveViewportElement(first(root.source.element), context))).toEqual(
            content(resolveViewportElement(native, context)),
          );
        }
        noCallbacks(root.source.element);
      } finally {
        root.unmount();
      }
    },
  );

  it("reconciles Avatar icon and badge as React-owned slots", () => {
    const root = UI.createRoot();
    try {
      root.render(<UI.Avatar icon={<text>A</text>} badge={<text>Online</text>} />);
      const actual = first(root.source.element);
      const native = Native.Avatar({
        icon: Native.Text({ text: "A" }),
        badge: Native.Text({ text: "Online" }),
      });
      expect(JSON.stringify(content(actual))).toContain("Online");
      expect(actual.children.length).toBe(native.children.length);
    } finally {
      root.unmount();
    }
  });

  it("keeps keyed streaming controllers and retained windows through continuous commits", () => {
    const transcript = new TranscriptController({
      followTail: false,
      entries: [
        { id: "a", content: "first" },
        { id: "b", content: "second" },
      ],
    });
    const stream = new AgentStreamController();
    const root = UI.createRoot();
    const render = (reverse: boolean): void => {
      const children = [
        <UI.Transcript key="transcript" controller={transcript} maxMaterialized={1} offset={0} />,
        <UI.AgentStream key="stream" controller={stream} />,
      ];
      root.render(<StrictMode>{reverse ? children.toReversed() : children}</StrictMode>);
    };
    try {
      render(false);
      const key = first(root.source.element).key;
      for (let index = 0; index < 20; index += 1) {
        expect(
          transcript.append({ id: `new-${String(index)}`, content: `update ${String(index)}` }).ok,
        ).toBe(true);
        render(index % 2 === 0);
        const actual = root.source.element.children.find((child) => child.key === key);
        if (actual === undefined) throw new Error("stream host identity changed");
        const context = { viewport: { columns: 20, rows: 8 } };
        expect(content(resolveViewportElement(actual, context))).toEqual(
          content(
            resolveViewportElement(
              Native.Transcript({ controller: transcript, maxMaterialized: 1, offset: 0 }),
              context,
            ),
          ),
        );
      }
      expect(transcript.snapshot.followTail).toBe(false);
    } finally {
      root.unmount();
    }
    expect(transcript.snapshot.entries).toHaveLength(22);
  });

  it.each(
    cases.filter(
      ([name]) =>
        !["Avatar", "Image", "Media", "Sparkline", "Inspector", "TerminalSurface"].includes(name),
    ),
  )(
    "dispatches %s semantic callbacks once across keyed reorder and StrictMode",
    async (_name, react) => {
      const root = UI.createRoot();
      const calls: string[] = [];
      try {
        const bound = cloneElement(
          react as ReactElement<UICommonProps & { readonly onAction?: UI.UIActionHandler }>,
          {
            key: "surface",
            id: 77n,
            bindings: [
              {
                commandId: "surface.action",
                keyboardRoutes: [{ keys: ["Enter"] }],
                pointerRoutes: [{ gesture: "activate", button: "primary" }],
              },
            ],
            style: { interaction: { focusable: true } },
            onAction: (context) => {
              calls.push(context.inputRoute);
            },
          },
        );
        root.render(
          <StrictMode>
            {bound}
            <UI.Box key="other" />
          </StrictMode>,
        );
        const id = lower(root.source.element).nodes.find(
          (node) =>
            node.style.interaction.focusable &&
            node.bindings.some(
              (binding) =>
                binding.keyboardRoutes.some((route) => route.keys.includes("Enter")) &&
                binding.pointerRoutes.some((route) => route.gesture === "activate"),
            ),
        )?.id;
        if (id === undefined) throw new Error("missing action node");
        root.render(
          <StrictMode>
            <UI.Box key="other" />
            {bound}
          </StrictMode>,
        );
        const scene = lower(root.source.element, BigInt(id));
        await root.actionRegistry.dispatch(scene, id, { kind: "keyboard", key: "Enter" });
        await root.actionRegistry.dispatch(scene, id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        });
        expect(calls).toEqual(["keyboard", "pointer"]);
        noCallbacks(root.source.element);
      } finally {
        root.unmount();
      }
    },
  );
});
