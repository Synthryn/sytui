import type { ComponentDoc } from "../shared/doc.ts";
import { useState } from "react";
import { Button, CommandPalette } from "@synthryn/sytui";

// #region demo
function PaletteDemo() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-row justify-center">
      <Button onPress={() => setOpen(true)}>Open the palette</Button>
      <CommandPalette
        isOpen={open}
        onOpenChange={setOpen}
        sources={[
          {
            id: "commands",
            title: "Commands",
            items: [
              { id: "new", label: "New session", shortcut: "Ctrl+N" },
              { id: "model", label: "Switch model", shortcut: "Ctrl+M" },
              { id: "settings", label: "Open settings", owner: "core" },
            ],
          },
          {
            id: "sessions",
            title: "Sessions",
            items: [{ id: "s1", label: "Refactor the parser" }],
          },
        ]}
      />
    </div>
  );
}

const Demo = () => <PaletteDemo />;
// #endregion

// #region variant: Async source
function AsyncSearch() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-row justify-center">
      <Button onPress={() => setOpen(true)}>Search files</Button>
      <CommandPalette
        isOpen={open}
        onOpenChange={setOpen}
        sources={[
          {
            id: "files",
            title: "Files",
            items: (query) =>
              Promise.resolve(
                ["main.ts", "palette.ts", "README.md"]
                  .filter((name) => name.includes(query))
                  .map((name) => ({ id: name, label: name })),
              ),
          },
        ]}
      />
    </div>
  );
}

const AsyncSource = () => <AsyncSearch />;
// #endregion

const doc: ComponentDoc = {
  name: "CommandPalette",
  slug: "command-palette",
  group: "Layout",
  description:
    "A modal search over commands, files, sessions or any list, built on a modal overlay, an autocomplete input and a list box. Typing fuzzy-ranks the results, which are grouped, with the matched letters marked, shortcut chips and owner labels.",
  Demo,
  variants: [
    {
      title: "Async source",
      Demo: AsyncSource,
      source: `function AsyncSearch() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-row justify-center">
      <Button onPress={() => setOpen(true)}>Search files</Button>
      <CommandPalette
        isOpen={open}
        onOpenChange={setOpen}
        sources={[
          {
            id: "files",
            title: "Files",
            items: (query) =>
              Promise.resolve(
                ["main.ts", "palette.ts", "README.md"]
                  .filter((name) => name.includes(query))
                  .map((name) => ({ id: name, label: name })),
              ),
          },
        ]}
      />
    </div>
  );
}

const AsyncSource = () => <AsyncSearch />;`,
    },
  ],
  props: [
    {
      name: "sources",
      type: "CommandPaletteSource[]",
      description:
        "Result groups, in order: { id, title?, items }. A list of items is fuzzy-ranked. A function gets the query and an AbortSignal, may return a promise, and keeps its own order.",
    },
    {
      name: "onAction",
      type: "(item, source) => void",
      description: "Runs with the item chosen by Enter or a press. A disabled item never runs.",
    },
    { name: "isOpen", type: "boolean", description: "Whether the palette is open (controlled)." },
    { name: "defaultOpen", type: "boolean", description: "Whether it starts open." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when Escape, a backdrop press or an action closes it.",
    },
    {
      name: "closeOnAction",
      type: "boolean",
      default: "true",
      description: "Close the palette after a result runs.",
    },
    {
      name: "isDismissable",
      type: "boolean",
      default: "true",
      description: "A press on the backdrop closes the palette. Escape always does.",
    },
    {
      name: "placeholder",
      type: "string",
      default: '"Type a command"',
      description: "The input's placeholder.",
    },
    {
      name: "title",
      type: "string",
      default: '"Command palette"',
      description: "Names the dialog and the list for assistive tools.",
    },
    {
      name: "maxResults",
      type: "number",
      default: "100",
      description: "Most results drawn in all; typing more narrows them.",
    },
    {
      name: "emptyLabel",
      type: "string",
      default: '"No matching commands"',
      description: "Shown when nothing matches.",
    },
    {
      name: "loadingLabel",
      type: "string",
      default: '"Loading\u2026"',
      description: "Shown while a function source has not answered.",
    },
    {
      name: "failedLabel",
      type: "(source: string) => string",
      description: "Shown for a function source whose promise rejected or that threw.",
    },
    {
      name: "hints",
      type: "string",
      default: '"\u2191\u2193 move  Enter run  Esc close"',
      description: "The key hints under the results; empty hides them.",
    },
    {
      name: "classes",
      type: "Partial<CommandPaletteClasses>",
      default: "COMMAND_PALETTE_CLASSES",
      description:
        "Replaces the classes of modal, dialog, input, list, item, header, label, match, description, owner, shortcut, empty, status and hints.",
    },
    {
      name: "shouldFocusOnHover",
      type: "boolean",
      description:
        "The pointer moves the focused result, so Enter runs the hovered one. Default false.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "ArrowDown, ArrowUp", action: "Moves through the results; focus stays in the input." },
    { key: "PageDown, PageUp", action: "Moves a page through the results." },
    { key: "Enter", action: "Runs the focused result: the first one until an arrow key moves it." },
    { key: "Escape", action: "Closes the palette and returns focus to where it was." },
  ],
  a11y: {
    role: "dialog",
    name: "title",
    states: [],
    notes: [
      "The input publishes aria-activedescendant for the focused result.",
      "Groups are labelled by their titles.",
    ],
  },
  source: `function PaletteDemo() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-row justify-center">
      <Button onPress={() => setOpen(true)}>Open the palette</Button>
      <CommandPalette
        isOpen={open}
        onOpenChange={setOpen}
        sources={[
          {
            id: "commands",
            title: "Commands",
            items: [
              { id: "new", label: "New session", shortcut: "Ctrl+N" },
              { id: "model", label: "Switch model", shortcut: "Ctrl+M" },
              { id: "settings", label: "Open settings", owner: "core" },
            ],
          },
          {
            id: "sessions",
            title: "Sessions",
            items: [{ id: "s1", label: "Refactor the parser" }],
          },
        ]}
      />
    </div>
  );
}

const Demo = () => <PaletteDemo />;`,
};

export default doc;
