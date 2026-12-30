import type { ComponentDoc } from "../shared/doc.ts";
import { DiffView } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DiffView
    fileName="greet.ts"
    context={1}
    oldText={
      'import { log } from "./log";\n\nlog("start");\nconst name = "world";\nconsole.log("hello " + name);\n'
    }
    newText={
      'import { log } from "./log";\n\nlog("start");\nconst name = "SyTUI";\nconsole.log(`hello ${name}`);\n'
    }
  />
);
// #endregion

// #region variant: Split
const Split = () => (
  <DiffView
    mode="split"
    fileName="greet.ts"
    oldText={'const name = "world";\nconsole.log("hello " + name);\n'}
    newText={'const name = "SyTUI";\nconsole.log(`hello ${name}`);\n'}
  />
);
// #endregion

// #region variant: Patch
const Patch = () => (
  <DiffView
    patch={"--- a/a.py\n+++ b/a.py\n@@ -1,2 +1,2 @@\n def f():\n-    return 1\n+    return 2\n"}
  />
);
// #endregion

const doc: ComponentDoc = {
  name: "DiffView",
  slug: "diff-view",
  group: "Typography",
  stage: "fill",
  description:
    "A unified diff, or the diff of two texts computed by the native engine, drawn unified or side by side with line numbers, syntax highlighting and long unchanged runs folded. A copy holds the code without gutters or markers.",
  Demo,
  variants: [
    {
      title: "Split",
      Demo: Split,
      source: `const Split = () => (
  <DiffView
    mode="split"
    fileName="greet.ts"
    oldText={'const name = "world";\\nconsole.log("hello " + name);\\n'}
    newText={'const name = "SyTUI";\\nconsole.log(\`hello \${name}\`);\\n'}
  />
);`,
    },
    {
      title: "Patch",
      Demo: Patch,
      source: `const Patch = () => (
  <DiffView
    patch={"--- a/a.py\\n+++ b/a.py\\n@@ -1,2 +1,2 @@\\n def f():\\n-    return 1\\n+    return 2\\n"}
  />
);`,
    },
  ],
  props: [
    {
      name: "patch",
      type: "string",
      description:
        "Unified diff text, such as `git diff` output or one hunk. Wins over oldText and newText.",
    },
    {
      name: "oldText",
      type: "string",
      description:
        "The old text, diffed against newText. Past 1024 edited lines the diff shows one replaced block.",
    },
    { name: "newText", type: "string", description: "The new text; see oldText." },
    {
      name: "fileName",
      type: "string",
      description:
        "Names the file of an oldText and newText diff, for its header row and language.",
    },
    {
      name: "language",
      type: "string",
      description:
        "A language name or alias such as ts or python. Default: the extension of the file name. Unknown draws plain text.",
    },
    {
      name: "mode",
      type: '"unified" | "split"',
      default: '"unified"',
      description:
        "Split puts old and new side by side, pairing a run of removals with the additions after it.",
    },
    {
      name: "splitMinWidth",
      type: "number",
      default: "80",
      description:
        "Narrowest view in columns that keeps split mode; narrower falls back to unified.",
    },
    {
      name: "context",
      type: "number",
      default: "3",
      description:
        "Unchanged lines kept next to a change. Longer runs fold into a button that expands them; Infinity folds nothing.",
    },
    {
      name: "lineNumbers",
      type: "boolean",
      default: "true",
      description: "Draws the old and new line numbers; they are not selectable and never copied.",
    },
    {
      name: "fileHeaders",
      type: "boolean",
      default: "true",
      description: "Draws a row naming each file of a patch.",
    },
    {
      name: "range",
      type: "{ first: number; count: number }",
      description:
        "Draws and highlights only these rows, counted after folding, for viewers over large diffs.",
    },
    {
      name: "maxRows",
      type: "number",
      default: "500",
      description:
        "Most rows drawn without a range; a note under the view says how many are hidden.",
    },
    {
      name: "parseBudget",
      type: "number",
      default: "1000",
      description: "Most lines parsed per render to reach a range.",
    },
    {
      name: "classes",
      type: "Partial<DiffViewClasses>",
      default: "DIFF_VIEW_CLASSES",
      description:
        "Replaces the classes of parts such as root, hunk, line and gutter; `tokens` sets them per highlight class. DIFF_VIEW_CLASSES lists them.",
    },
    {
      name: "collapsedLabel",
      type: "(hidden: number) => string",
      description: "The label of a folded run.",
    },
    {
      name: "moreLabel",
      type: "(hidden: number) => string",
      description: "The note under a capped view.",
    },
    { name: "emptyLabel", type: "string", description: "The note of a diff with no changed line." },
    { name: "wrap", type: "boolean", description: "Folds long lines instead of clipping them." },
    { name: "className", type: "string", description: "Added to the root's classes." },
    { name: "id", type: "string", description: "Element id." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The view's host element." },
  ],
  renderProps: [],
  dataAttributes: [
    { name: "data-diff-view", description: "unified or split: the layout in use." },
    { name: "data-op", description: "context, add or remove, on a row or a split side." },
    { name: "data-token", description: "The highlight class of a token." },
  ],
  keys: [{ key: "Enter, Space", action: "Expands the focused folded run." }],
  a11y: {
    role: "none",
    name: "its text",
    states: [],
    notes: [
      "The code is plain text for assistive tools; gutters and markers are not part of it.",
      "A folded run is a button named by its label.",
    ],
  },
  source: `const Demo = () => (
  <DiffView
    fileName="greet.ts"
    context={1}
    oldText={
      'import { log } from "./log";\\n\\nlog("start");\\nconst name = "world";\\nconsole.log("hello " + name);\\n'
    }
    newText={
      'import { log } from "./log";\\n\\nlog("start");\\nconst name = "SyTUI";\\nconsole.log(\`hello \${name}\`);\\n'
    }
  />
);`,
};

export default doc;
