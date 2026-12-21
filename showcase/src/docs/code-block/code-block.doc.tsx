import type { ComponentDoc } from "../shared/doc.ts";
import { CodeBlock } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <CodeBlock
    language="ts"
    lineNumbers
    highlightLines={[2]}
    code={'const name = "SyTUI";\nconsole.log(`hello ${name}`);'}
  />
);
// #endregion

// #region variant: Plain text
const Plain = () => <CodeBlock code={"no language, no colours"} />;
// #endregion

const doc: ComponentDoc = {
  name: "CodeBlock",
  slug: "code-block",
  group: "Typography",
  stage: "fill",
  description:
    "Source code with syntax highlighting done by the native engine for about fifty languages. Token classes map to Tailwind classes through one overridable table, and a copy holds the code without the line-number gutter.",
  Demo,
  variants: [
    {
      title: "Plain text",
      Demo: Plain,
      source: `const Plain = () => <CodeBlock code={"no language, no colours"} />;`,
    },
  ],
  props: [
    { name: "code", type: "string", description: "The code to show." },
    {
      name: "language",
      type: "string",
      default: '""',
      description:
        "A language name or alias such as ts, python, sh or yml. Empty or unknown draws plain text.",
    },
    {
      name: "lineNumbers",
      type: "boolean",
      default: "false",
      description: "Draws a line-number gutter that is not selectable and never copied.",
    },
    {
      name: "wrap",
      type: "boolean",
      default: "false",
      description:
        "Folds long lines onto further rows, breaking between tokens; a single token wider than the block is still clipped. Off clips every line at the block's edge.",
    },
    {
      name: "highlightLines",
      type: "(number | [number, number])[]",
      description: "Lines to mark, numbered from 1 as the gutter shows them.",
    },
    {
      name: "range",
      type: "{ first: number; count: number }",
      description:
        "Draws only this window of the code. Only the window is highlighted, so a viewer over a huge input passes the rows it shows; the engine resumes parsing from remembered checkpoints instead of the first line.",
    },
    {
      name: "showLanguage",
      type: "boolean",
      default: "false",
      description: "Draws the grammar's name above the lines.",
    },
    {
      name: "copyButton",
      type: "boolean",
      default: "false",
      description:
        "Draws a Copy button in the header row that writes the whole code, without the gutter, to the clipboard and reads Copied for two seconds.",
    },
    {
      name: "copyLabel",
      type: "(copied: boolean) => string",
      description: "The label of the copy button, also its accessible name.",
    },
    {
      name: "copyIcon",
      type: "(copied: boolean) => string",
      description:
        "The icon before the copy label, a copy glyph and then a check while copied; return an empty string for none.",
    },
    {
      name: "onCopy",
      type: "(text: string) => void",
      description: "Called with the text the copy button wrote.",
    },
    {
      name: "firstLineNumber",
      type: "number",
      default: "1",
      description: "The gutter number of the code's first line.",
    },
    {
      name: "maxLines",
      type: "number",
      default: "500",
      description:
        "Most lines drawn without a range; a note under the block says how many are hidden.",
    },
    {
      name: "parseBudget",
      type: "number",
      default: "1000",
      description:
        "Most lines the highlighter parses only to reach the window in one render. A window further away shows plain text, then fills in as later renders continue the parse.",
    },
    {
      name: "classes",
      type: "Partial<CodeBlockClasses>",
      default: "CODE_BLOCK_CLASSES",
      description:
        "Replaces the classes of root, header, label, line, lineHighlighted, gutter, code, token, codeClipped, codeWrapped and more, and, under tokens, the class of each highlight class.",
    },
    {
      name: "moreLabel",
      type: "(hidden: number) => string",
      description: "The note under a capped block.",
    },
    { name: "className", type: "string", description: "Added to the root's classes." },
    { name: "id", type: "string", description: "Element id." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The block's host element." },
  ],
  renderProps: [],
  dataAttributes: [
    { name: "data-code-block", description: "The grammar used, or plain." },
    { name: "data-line", description: "The gutter number of a line." },
    { name: "data-highlighted", description: "Set on a line named in highlightLines." },
    { name: "data-token", description: "The highlight class of a token." },
  ],
  keys: [],
  a11y: {
    role: "none",
    name: "its text",
    states: [],
    notes: ["The code is plain text for assistive tools; the gutter is not part of it."],
  },
  source: `const Demo = () => (
  <CodeBlock
    language="ts"
    lineNumbers
    highlightLines={[2]}
    code={'const name = "SyTUI";\\nconsole.log(\`hello \${name}\`);'}
  />
);`,
};

export default doc;
