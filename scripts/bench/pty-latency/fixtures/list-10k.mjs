// 10,000-row windowed list (design C6 2.5): the keys the bench sends move the focused row, the
// Virtualizer mounts about three viewports of rows and spaces out the rest.
import { createElement as h, useEffect, useRef, useState } from "react";
import { Item, useListState } from "react-stately";
import { Virtualizer, VirtualRows, cellHeight, run, useVirtualCollection } from "sytui";

const ROWS = 10_000;
const items = Array.from({ length: ROWS }, (_, index) => ({
  id: `r${index}`,
  name: `Item ${index}`,
}));
const renderItem = (item) => h(Item, { key: item.id }, item.name);

function List() {
  const { collection } = useListState({ items, children: renderItem });
  const [focused, setFocused] = useState("r0");
  const virtual = useVirtualCollection({ collection, persistedKeys: [focused] });
  const root = useRef(null);
  useEffect(() => root.current?.focus(), []);
  const move = (to) => {
    const index = Math.max(0, Math.min(ROWS - 1, to));
    setFocused(`r${index}`);
    virtual.scrollToKey(`r${index}`);
  };
  const keys = {
    ArrowDown: (at) => at + 1,
    PageDown: (at) => at + Math.max(1, virtual.viewport().rows - 1),
    Home: () => 0,
    End: () => ROWS - 1,
  };
  return h(
    "view",
    {
      ref: (node) => {
        root.current = node;
        virtual.scrollProps.ref(node);
      },
      onLayoutChange: virtual.scrollProps.onLayoutChange,
      focusable: true,
      className: "h-full w-full overflow-y-auto",
      onKeyDown: (event) => {
        if (keys[event.key] === undefined) return;
        event.preventDefault();
        move(keys[event.key](Number(focused.slice(1))));
      },
    },
    h(VirtualRows, {
      virtual,
      renderItem: (view) =>
        h(
          "text",
          { style: cellHeight(view.height) },
          view.key === focused ? `> ${view.node.textValue}` : `  ${view.node.textValue}`,
        ),
    }),
  );
}

run(h(Virtualizer, null, h(List)));
