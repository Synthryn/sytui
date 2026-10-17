import { describe, expect, it } from "vitest";
import {
  Text,
  View,
  Input,
  Portal,
  Overlay,
  createElement,
  createViewportElement,
  createElementFallback,
  lowerSemanticTreeWithMetadata,
  type UIElement,
} from "../src/index.ts";
import {
  retainDefaultTextSelection,
  copyDefaultTextSelection,
} from "../src/text-selection-intent.ts";

function content(): UIElement {
  return retainDefaultTextSelection(Text({ text: "Copy", selectable: true }));
}
function project(root: UIElement) {
  const result = lowerSemanticTreeWithMetadata(root, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 40, rows: 8 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
function selections(root: UIElement): boolean[] {
  const output = project(root);
  const scene = output.scene.nodes.flatMap((node) =>
    node.props.kind === "text" ? [node.props.selectable] : [],
  );
  const native: boolean[] = [];
  const walk = (element: UIElement): void => {
    if (element.kind === "text") native.push(element.props.selectable === true);
    element.children.forEach(walk);
  };
  walk(output.nativeRoot);
  expect(native).toEqual(scene);
  return scene;
}
const action = { commandId: "custom.activate", title: "Activate" };

describe("materialized text selection defaults", () => {
  it.each([
    [undefined, false],
    ["non-array", false],
    [[], true],
    [[{ gesture: "activate", button: "primary" }], false],
    [[{ gesture: "drag", button: null }], false],
    [[{ gesture: "context", button: "primary" }], true],
    [[{ gesture: "scroll", button: "primary" }], true],
    [[{ gesture: "activate", button: "secondary" }], true],
    [[{ gesture: "drag", button: "auxiliary" }], true],
  ] as const)("materializes normalized route declarations %j", (routes, expected) => {
    const root = createElement(
      "view",
      {
        bindings: [
          {
            ...action,
            disabled: true,
            keyboardRoutes: [{ keys: ["x"] }],
            ...(routes === undefined ? {} : { pointerRoutes: routes }),
          },
        ],
      },
      content(),
    );
    expect(selections(root)).toEqual([expected]);
  });

  it("resolves each reused occurrence without changing the authored text or concrete output", () => {
    const text = content();
    const projected = project(
      View({ children: [View({ bindings: [action], children: text }), text] }),
    );
    expect(
      selections(View({ children: [View({ bindings: [action], children: text }), text] })),
    ).toEqual([false, true]);
    expect(selections(projected.nativeRoot)).toEqual([false, true]);
    expect(selections(text)).toEqual([true]);
    expect(selections(View({ bindings: [action], children: Text({ text: "Native" }) }))).toEqual([
      false,
    ]);
  });

  it("preserves explicit choices, structural keys and raw selectable patches", () => {
    const source = content();
    const keyed = createElementFallback(() => source, { key: "key" });
    const explicit = copyDefaultTextSelection(source, Text({ text: "Copy", selectable: true }), {
      selectable: true,
    });
    expect(
      selections(
        View({
          bindings: [action],
          children: [keyed, explicit, Text({ text: "No", selectable: false })],
        }),
      ),
    ).toEqual([false, true, false]);
  });

  it.each([true, false])(
    "fresh responsive output owns intent instead of fallback: %s",
    (fallbackDefault) => {
      const fallback = fallbackDefault ? content() : Text({ text: "Copy", selectable: true });
      const fresh = fallbackDefault ? Text({ text: "Copy", selectable: true }) : content();
      const responsive = createViewportElement(() => fresh, undefined, "responsive", fallback);
      expect(selections(View({ bindings: [action], children: responsive }))).toEqual([
        fallbackDefault,
      ]);
    },
  );

  it("retains inherited scope through inert wrappers and resets it at structural boundaries", () => {
    const inert = View({ bindings: [{ ...action, pointerRoutes: [] }], children: content() });
    const root = View({
      bindings: [action],
      children: [
        inert,
        Input({ value: "", children: content() }),
        Portal({ target: "floating", children: content() }),
        Overlay({ children: content() }),
        Overlay({ bindings: [action], children: content() }),
      ],
    });
    expect(selections(root)).toEqual([false, true, true, true, false]);
  });
});
