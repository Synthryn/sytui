import type { ComponentDoc } from "../shared/doc.ts";
import { axesOf, REST } from "../shared/axes.ts";
import { Chip } from "@synthryn/sytui";
import { useState } from "react";

// #region demo
const Demo = () => {
  const [tags, setTags] = useState(["main.ts", "notes.md"]);
  return (
    <div className="flex flex-row flex-wrap gap-[2ch]">
      <Chip>Read only</Chip>
      <Chip onPress={() => setTags(["main.ts", "notes.md"])}>Reset</Chip>
      {tags.map((tag) => (
        <Chip key={tag} onRemove={() => setTags(tags.filter((other) => other !== tag))}>
          {tag}
        </Chip>
      ))}
      <Chip isDisabled>Locked</Chip>
    </div>
  );
};
// #endregion

const doc: ComponentDoc = {
  name: "Chip",
  slug: "chip",
  group: "Status",
  description: "A compact labelled mark, one row high, that can be pressed or removed.",
  Demo,
  axes: axesOf({
    states: [
      REST,
      { id: "isDisabled", label: "Disabled", kind: "prop", props: { isDisabled: true } },
    ],
    cell: 16,
    draw: (_row, _size, props) => (
      <Chip {...props} onRemove={() => {}}>
        Draft
      </Chip>
    ),
    code: () => "<Chip onRemove={remove}>Draft</Chip>",
  }),
  props: [
    {
      name: "onPress",
      type: "(event: PressEvent) => void",
      description: "Makes the label pressable.",
    },
    { name: "onRemove", type: "() => void", description: "Adds a remove button after the label." },
    { name: "isDisabled", type: "boolean", description: "Neither presses nor removes." },
    {
      name: "className",
      type: "string | function",
      description: "A string adds classes; a function replaces them.",
    },
    { name: "children", type: "ReactNode", description: "The label." },
  ],
  renderProps: [{ name: "isDisabled", type: "boolean", description: "The chip is disabled." }],
  dataAttributes: [{ name: "data-disabled", description: "The chip is disabled." }],
  keys: [
    { key: "Tab", action: "Moves to the label, then to the remove button." },
    { key: "Enter or Space", action: "Presses the focused part." },
  ],
  a11y: {
    role: "button for a pressable label and for the remove button",
    name: "its text; the remove button adds it to the word Remove",
    states: ["disabled"],
    notes: [],
  },
  source: `const Demo = () => {
  const [tags, setTags] = useState(["main.ts", "notes.md"]);
  return (
    <div className="flex flex-row flex-wrap gap-[2ch]">
      <Chip>Read only</Chip>
      <Chip onPress={() => setTags(["main.ts", "notes.md"])}>Reset</Chip>
      {tags.map((tag) => (
        <Chip key={tag} onRemove={() => setTags(tags.filter((other) => other !== tag))}>
          {tag}
        </Chip>
      ))}
      <Chip isDisabled>Locked</Chip>
    </div>
  );
};`,
};

export default doc;
