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

const routeCases = [
  {
    name: "undefined routes",
    root: () =>
      createElement(
        "view",
        {
          bindings: [{ ...action, disabled: true, keyboardRoutes: [{ keys: ["x"] }] }],
        },
        content(),
      ),
    expected: false,
  },
  {
    name: "non-array routes",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: "non-array",
            },
          ],
        },
        content(),
      ),
    expected: false,
  },
  {
    name: "empty routes",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: [],
            },
          ],
        },
        content(),
      ),
    expected: true,
  },
  {
    name: "primary activation",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: [{ gesture: "activate", button: "primary" }],
            },
          ],
        },
        content(),
      ),
    expected: false,
  },
  {
    name: "null-button drag",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: [{ gesture: "drag", button: null }],
            },
          ],
        },
        content(),
      ),
    expected: false,
  },
  {
    name: "primary context",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: [{ gesture: "context", button: "primary" }],
            },
          ],
        },
        content(),
      ),
    expected: true,
  },
  {
    name: "primary scroll",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: [{ gesture: "scroll", button: "primary" }],
            },
          ],
        },
        content(),
      ),
    expected: true,
  },
  {
    name: "secondary activation",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: [{ gesture: "activate", button: "secondary" }],
            },
          ],
        },
        content(),
      ),
    expected: true,
  },
  {
    name: "auxiliary drag",
    root: () =>
      createElement(
        "view",
        {
          bindings: [
            {
              ...action,
              disabled: true,
              keyboardRoutes: [{ keys: ["x"] }],
              pointerRoutes: [{ gesture: "drag", button: "auxiliary" }],
            },
          ],
        },
        content(),
      ),
    expected: true,
  },
] as const;

describe("materialized text selection defaults", () => {
  it.each(routeCases)("materializes normalized route declarations: $name", ({ root, expected }) => {
    expect(selections(root())).toEqual([expected]);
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

  it("fresh responsive output keeps explicit selection instead of a default-intent fallback", () => {
    const fallback = content();
    const fresh = Text({ text: "Copy", selectable: true });
    const responsive = createViewportElement(() => fresh, undefined, "responsive", fallback);
    expect(selections(View({ bindings: [action], children: responsive }))).toEqual([true]);
  });

  it("fresh responsive output keeps default intent instead of an explicit-selection fallback", () => {
    const fallback = Text({ text: "Copy", selectable: true });
    const fresh = content();
    const responsive = createViewportElement(() => fresh, undefined, "responsive", fallback);
    expect(selections(View({ bindings: [action], children: responsive }))).toEqual([false]);
  });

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
