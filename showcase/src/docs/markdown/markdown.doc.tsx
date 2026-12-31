import type { ComponentDoc } from "../shared/doc.ts";
import { Markdown } from "@synthryn/sytui";

// #region demo
const ANSWER = [
  "# Release notes",
  "",
  "SyTUI draws **Markdown** with `inline code` and [links](https://example.com).",
  "",
  "- [x] parse in Rust",
  "- [ ] ship the docs",
  "",
  "| Name | Kind |",
  "| :--- | ---: |",
  "| Markdown | component |",
  "",
  "> [!NOTE]",
  "> alerts keep their kind",
  "",
  "```ts",
  "const answer: number = 42;",
  "```",
].join("\n");

const Demo = () => <Markdown source={ANSWER} />;
// #endregion

// #region variant: Streaming
const Streaming = () => <Markdown source={"Text still arriving, **half a"} streaming />;
// #endregion

// #region variant: Custom classes
const Custom = () => (
  <Markdown
    source={"## Themed\n\nA `chip` and a [link](https://example.com)."}
    classes={{
      heading2: "text-xl font-bold text-ring",
      inlineCode: "bg-accent text-accent-foreground px-1",
    }}
  />
);
// #endregion

const doc: ComponentDoc = {
  name: "Markdown",
  slug: "markdown",
  group: "Typography",
  stage: "fill",
  description:
    "CommonMark and GFM drawn as SyTUI elements, parsed by the native engine. Every element's classes come from one overridable class map, and a streaming source parses only its trailing open block.",
  Demo,
  variants: [
    {
      title: "Streaming",
      Demo: Streaming,
      source: `const Streaming = () => <Markdown source={"Text still arriving, **half a"} streaming />;`,
    },
    {
      title: "Custom classes",
      Demo: Custom,
      source: `const Custom = () => (
  <Markdown
    source={"## Themed\\n\\nA \`chip\` and a [link](https://example.com)."}
    classes={{
      heading2: "text-xl font-bold text-ring",
      inlineCode: "bg-accent text-accent-foreground px-1",
    }}
  />
);`,
    },
  ],
  props: [
    { name: "source", type: "string", description: "The Markdown text." },
    {
      name: "streaming",
      type: "boolean",
      default: "false",
      description:
        "For text still arriving: appended text parses only the last open block. Turn it off when done, so reference links resolve.",
    },
    {
      name: "copyAs",
      type: '"rendered" | "source"',
      default: '"rendered"',
      description:
        "What the copy key writes to the clipboard: the text as drawn, or the Markdown source.",
    },
    {
      name: "copyable",
      type: "boolean",
      default: "true",
      description: "The document takes focus and copies on the copy key.",
    },
    {
      name: "copyKey",
      type: "string",
      default: '"y"',
      description:
        "The key that copies a focused document: a key name with optional ctrl+, shift+ and alt+ prefixes. Ctrl+C is left to the application's interrupt.",
    },
    {
      name: "onCopy",
      type: "(text: string) => void",
      description: "Called with the text the copy key wrote.",
    },
    {
      name: "onOpenLink",
      type: "(uri: string) => void",
      description:
        "Called when a link is pressed. Links with unsafe addresses are drawn as plain text, with the address after the label.",
    },
    {
      name: "appLinkSchemes",
      type: "readonly string[]",
      description:
        "Schemes your app opens itself, without the colon. Their links reach onOpenLink and are never written to the terminal as hyperlinks.",
    },
    {
      name: "classes",
      type: "Partial<MarkdownClasses>",
      default: "MARKDOWN_CLASSES",
      description:
        "Replaces the Tailwind classes of any element: root, paragraph, heading1 to heading6, strong, emphasis, strikethrough, inlineCode, link, image, blockQuote, the alert kinds, list, orderedList, item, itemMarker, itemBody, thematicBreak, the table parts, the cell alignments and codeBlock.",
    },
    {
      name: "scaleHeadings",
      type: "number",
      default: "0",
      description:
        "Draws headings up to this level at double size (1 is # only), if the app runs with textSizing (Kitty).",
    },
    {
      name: "markers",
      type: "Partial<MarkdownMarkers>",
      default: "MARKDOWN_DEFAULTS.markers",
      description:
        "List bullets by depth, the ordered-number suffix and task markers; taskBox draws a read-only checkbox instead of a text marker.",
    },
    {
      name: "imageLabel",
      type: "(alt: string) => string",
      description: "The text standing in for an image, which a terminal cannot draw inline.",
    },
    {
      name: "alertTitle",
      type: "(kind: string) => string",
      description: "The title line of a GFM alert such as `> [!NOTE]`.",
    },
    {
      name: "codeBlock",
      type: "Partial<CodeBlockProps>",
      default: "{}",
      description:
        "Props for every fenced code block: lineNumbers, wrap, classes and the rest. Fences show their language and a Copy button unless showLanguage or copyButton is turned off.",
    },
    {
      name: "range",
      type: "MarkdownRange",
      description:
        "Mounts only these top-level blocks, numbered from 0; the rest are parsed but not drawn.",
    },
    {
      name: "onBlockCount",
      type: "(count: number) => void",
      description: "Called with the number of top-level blocks whenever it changes.",
    },
    { name: "className", type: "string", description: "Added to the root's classes." },
    { name: "id", type: "string", description: "Element id." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The document's host element." },
  ],
  renderProps: [],
  dataAttributes: [
    {
      name: "data-markdown",
      description:
        "Names what each element is: document, paragraph, heading, blockQuote, list, item, itemMarker, table, tableRow, tableCell, thematicBreak, strong, emphasis, strikethrough, inlineCode, link, image.",
    },
    { name: "data-copy-as", description: "The document's copy mode, rendered or source." },
    { name: "data-alert", description: "The GFM alert kind of a block quote." },
    { name: "data-task", description: "checked or unchecked on a task list item." },
  ],
  keys: [
    { key: "Y", action: "Copies the document as source Markdown or rendered text (copyKey)." },
  ],
  a11y: {
    role: "none",
    name: "its text",
    states: [],
    notes: [
      "Headings, lists, list items, tables, rows, cells, links and separators keep their roles, so the accessibility tree mirrors the document.",
    ],
  },
  source: `const ANSWER = [
  "# Release notes",
  "",
  "SyTUI draws **Markdown** with \`inline code\` and [links](https://example.com).",
  "",
  "- [x] parse in Rust",
  "- [ ] ship the docs",
  "",
  "| Name | Kind |",
  "| :--- | ---: |",
  "| Markdown | component |",
  "",
  "> [!NOTE]",
  "> alerts keep their kind",
  "",
  "\`\`\`ts",
  "const answer: number = 42;",
  "\`\`\`",
].join("\\n");

const Demo = () => <Markdown source={ANSWER} />;`,
};

export default doc;
