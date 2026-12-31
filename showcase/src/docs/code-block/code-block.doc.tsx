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
    "Source code with syntax highlighting done by the native engine for more than two hundred languages. Token classes map to Tailwind classes through one overridable table, and a copy holds the code without the line-number gutter.",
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
        "Wraps long lines between tokens; a token wider than the block is clipped. When off, lines are clipped.",
    },
    {
      name: "highlightLines",
      type: "(number | [number, number])[]",
      description: "Lines to mark, numbered from 1 as the gutter shows them.",
    },
    {
      name: "range",
      type: "{ first: number; count: number }",
      description: "Draws and highlights only these lines, for viewers over large inputs.",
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
        "Adds a button that copies the code without line numbers and reads Copied, or Sent where the terminal may not take it, for two seconds.",
    },
    {
      name: "copyLabel",
      type: "(state: CodeCopyState) => string",
      description:
        "The label of the copy button, also its accessible name. The state is idle, copied, sent or failed.",
    },
    {
      name: "copyIcon",
      type: "(state: CodeCopyState) => ReactNode",
      description:
        "The icon before the label: by default the copy icon on pixels and nothing on cells, then a check once copied or sent. Return an empty string for none.",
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
        "Most lines parsed per render to reach a range. A far range shows plain text until parsing catches up.",
    },
    {
      name: "classes",
      type: "Partial<CodeBlockClasses>",
      default: "CODE_BLOCK_CLASSES",
      description:
        "Replaces the classes of parts such as root, header, line and gutter; `tokens` sets them per highlight class. CODE_BLOCK_CLASSES lists them.",
    },
    {
      name: "moreLabel",
      type: "(hidden: number) => string",
      description: "The note under a capped block.",
    },
    {
      name: "tabSize",
      type: "number",
      description:
        "Columns between tab stops. Default 4. Selected code copies spaces; the copy button keeps tabs.",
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
