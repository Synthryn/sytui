import type { UIKey } from "@sytui/jsx";

import { createActionBinding } from "../actions.ts";
import { collectionActionId } from "../component-utils.ts";
import type { TreeItem } from "./tree.ts";

const TREE_TYPEAHEAD_KEYS = Object.freeze(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    .split("")
    .filter((key) => key.toLowerCase() !== "j" && key.toLowerCase() !== "k")
    .map((key) => ({ keys: [key] })),
);

export function treeExpansionBindings(
  item: TreeItem,
  disabled: boolean,
  treeId: UIKey | undefined,
  itemKey: UIKey | undefined,
  index: number,
): readonly ReturnType<typeof createActionBinding>[] {
  return [
    createActionBinding({
      actionId: collectionActionId(treeId, "tree-item", itemKey, index, "collapse"),
      commandId: item.collapseCommandId ?? "tree.collapse",
      title: `collapse ${item.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowLeft"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      actionId: collectionActionId(treeId, "tree-item", itemKey, index, "expand"),
      commandId: item.expandCommandId ?? "tree.expand",
      title: `expand ${item.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowRight"] }],
      pointerRoutes: [],
    }),
  ];
}

export function treeNavigationBindings(
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return [
    ...treeLinearNavigationBindings(disabled),
    createActionBinding({
      commandId: "tree.parent",
      title: "parent tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowLeft"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.child",
      title: "child tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowRight"] }],
      pointerRoutes: [],
    }),
  ];
}

export function treeLinearNavigationBindings(
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return [
    createActionBinding({
      commandId: "tree.typeahead",
      title: "find tree item",
      disabled,
      keyboardRoutes: TREE_TYPEAHEAD_KEYS,
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.scroll",
      title: "scroll tree",
      disabled,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
    createActionBinding({
      commandId: "tree.previous",
      title: "previous tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }, { keys: ["Shift+ArrowUp"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.next",
      title: "next tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }, { keys: ["Shift+ArrowDown"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.first",
      title: "first tree item",
      disabled,
      keyboardRoutes: [{ keys: ["Home"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.last",
      title: "last tree item",
      disabled,
      keyboardRoutes: [{ keys: ["End"] }],
      pointerRoutes: [],
    }),
  ];
}
