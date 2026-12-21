import { useRef, useState } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button, VirtualFeed, type VirtualFeedHandle } from "@synthryn/sytui";

// #region demo
const messages = Array.from({ length: 5000 }, (_, id) => ({
  id,
  text: `Message ${id}: ${"a line of the conversation ".repeat(1 + (id % 4))}`,
}));

function Chat() {
  const feed = useRef<VirtualFeedHandle>(null);
  const [atTail, setAtTail] = useState(true);
  return (
    <div className="flex flex-col h-[9ch] w-full">
      <VirtualFeed
        ref={feed}
        aria-label="Messages"
        items={messages}
        getKey={(message) => message.id}
        renderItem={(message) => <div className="pb-1">{message.text}</div>}
        onTailChange={setAtTail}
        className="flex flex-col flex-1"
      />
      {atTail ? null : <Button onPress={() => feed.current?.jumpToTail()}>Jump to latest</Button>}
    </div>
  );
}
const Demo = () => <Chat />;
// #endregion

// #region variant: Opened at the oldest item, not following
const OlderFirst = () => (
  <VirtualFeed
    aria-label="Log"
    items={Array.from({ length: 200 }, (_, id) => ({ id, line: `entry ${id}` }))}
    getKey={(entry) => entry.id}
    renderItem={(entry) => <div>{entry.line}</div>}
    initialPosition="head"
    followTail={false}
    overscan={2}
    className="flex flex-col h-[6ch] w-full"
  />
);
// #endregion

const doc: ComponentDoc = {
  name: "VirtualFeed",
  slug: "virtual-feed",
  group: "Layout",
  stage: "fill",
  description:
    "A transcript of any length: items keep their natural, measured height and may grow while they stream, and only the items near the viewport are mounted. It follows the newest item only while you are at it, and prepending older items does not move the viewport.",
  Demo,
  variants: [
    {
      title: "Opened at the oldest item, not following",
      Demo: OlderFirst,
      source: `const OlderFirst = () => (
  <VirtualFeed
    aria-label="Log"
    items={Array.from({ length: 200 }, (_, id) => ({ id, line: \`entry \${id}\` }))}
    getKey={(entry) => entry.id}
    renderItem={(entry) => <div>{entry.line}</div>}
    initialPosition="head"
    followTail={false}
    overscan={2}
    className="flex flex-col h-[6ch] w-full"
  />
);`,
    },
  ],
  props: [
    {
      name: "items",
      type: "readonly T[]",
      description:
        "The whole feed, oldest first. Append new items, prepend older pages, replace an item as it streams.",
    },
    {
      name: "getKey",
      type: "(item: T, index: number) => Key",
      description:
        "A stable key of an item: it keeps its mounted element and its place in the viewport.",
    },
    {
      name: "renderItem",
      type: "(item: T, index: number) => ReactNode",
      description:
        "Renders one item at its natural height. Keep it stable (memoized) so unchanged items are not rendered again.",
    },
    {
      name: "overscan",
      type: "number",
      default: "1",
      description: "Pages of content kept mounted above and below the viewport.",
    },
    {
      name: "estimatedItemHeight",
      type: "number",
      default: "4",
      description: "Rows assumed for an item that has not been laid out yet.",
    },
    {
      name: "initialItems",
      type: "number",
      default: "24",
      description: "Items mounted before the viewport is measured, and around a jump.",
    },
    {
      name: "initialPosition",
      type: '"head" | "tail"',
      default: '"tail"',
      description: "Whether the feed opens at its newest or its oldest item.",
    },
    {
      name: "followTail",
      type: "boolean",
      default: "true",
      description:
        "Keep following the newest item while the viewport is at it. Scrolling away stops it; reaching the end again resumes it.",
    },
    {
      name: "onTailChange",
      type: "(atTail: boolean) => void",
      description: "The viewport reached or left the end of the newest item.",
    },
    {
      name: "onLeaveTail",
      type: "() => void",
      description: 'The viewport left the tail: the cue for a "new messages" pill.',
    },
    {
      name: "onStartReached",
      type: "() => void",
      description:
        "The viewport came within one overscan page of the oldest item: load an older page and prepend it.",
    },
    {
      name: "onVisibleRangeChange",
      type: "(range: { first: number; last: number }) => void",
      description: "The items in the viewport changed.",
    },
    {
      name: "className",
      type: "string",
      default: '"flex flex-col h-full w-full"',
      description: "Replaces the default class of the scroll container.",
    },
    { name: "id", type: "string", description: "Element id." },
    { name: "aria-label", type: "string", description: "Accessible name of the feed." },
    {
      name: "ref",
      type: "Ref<VirtualFeedHandle>",
      description:
        "`jumpToTail()`, `scrollToIndex(index, align)`, `scrollBy(delta, unit)` and `isAtTail()`.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Home", action: "Scroll to the oldest item." },
    { key: "End", action: "Scroll to the newest item." },
    { key: "PageUp / PageDown", action: "Scroll a page." },
    { key: "Wheel", action: "Scroll by rows; the mounted window follows." },
  ],
  a11y: {
    role: "feed",
    name: "aria-label",
    states: [],
    notes: [
      "The feed is one Tab stop; only the items near the viewport are in the accessibility tree.",
    ],
  },
  source: `const messages = Array.from({ length: 5000 }, (_, id) => ({
  id,
  text: \`Message \${id}: \${"a line of the conversation ".repeat(1 + (id % 4))}\`,
}));

function Chat() {
  const feed = useRef<VirtualFeedHandle>(null);
  const [atTail, setAtTail] = useState(true);
  return (
    <div className="flex flex-col h-[9ch] w-full">
      <VirtualFeed
        ref={feed}
        aria-label="Messages"
        items={messages}
        getKey={(message) => message.id}
        renderItem={(message) => <div className="pb-1">{message.text}</div>}
        onTailChange={setAtTail}
        className="flex flex-col flex-1"
      />
      {atTail ? null : <Button onPress={() => feed.current?.jumpToTail()}>Jump to latest</Button>}
    </div>
  );
}
const Demo = () => <Chat />;`,
};

export default doc;
