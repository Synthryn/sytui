import type { ComponentDoc } from "../shared/doc.ts";
import { TokenField, TokenInput } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <TokenField aria-label="Recipients" defaultValue={["ada@example.com"]}>
    <TokenInput placeholder="Add a recipient" />
  </TokenField>
);
// #endregion

// #region variant: Small and large
const Sizes = () => (
  <>
    <TokenField aria-label="Labels">
      <TokenInput size="small" placeholder="Add a label" />
    </TokenField>
    <TokenField aria-label="Reviewers">
      <TokenInput size="large" placeholder="Add a reviewer" />
    </TokenField>
  </>
);
// #endregion

const doc: ComponentDoc = {
  name: "TokenInput",
  slug: "token-input",
  group: "Text input",
  description: "The box of a TokenField: its tokens, then the text input, wrapping as needed.",
  Demo,
  stage: "wide",
  variants: [
    {
      title: "Small and large",
      Demo: Sizes,
      source: `const Sizes = () => (
  <>
    <TokenField aria-label="Labels">
      <TokenInput size="small" placeholder="Add a label" />
    </TokenField>
    <TokenField aria-label="Reviewers">
      <TokenInput size="large" placeholder="Add a reviewer" />
    </TokenField>
  </>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "placeholder", type: "string", description: "Shown while the input is empty." },
    {
      name: "size",
      type: '"small" | "default" | "large"',
      default: '"default"',
      description: "The height of the box while its tokens fit one line.",
    },
    { name: "autoFocus", type: "boolean", default: "false", description: "Focus on mount." },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the box, a function replaces its look.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is on the box." },
    { name: "isFocusWithin", type: "boolean", description: "The input or a token has focus." },
    { name: "isDisabled", type: "boolean", description: "The field takes no input." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
    { name: "isReadOnly", type: "boolean", description: "The tokens cannot change." },
    { name: "isRequired", type: "boolean", description: "A token is needed." },
  ],
  dataAttributes: [],
  keys: [{ key: "Enter", action: "Adds the text as a token." }],
  a11y: {
    role: "textbox",
    name: "the TokenField's name",
    states: [],
    notes: [],
  },
  source: `const Demo = () => (
  <TokenField aria-label="Recipients" defaultValue={["ada@example.com"]}>
    <TokenInput placeholder="Add a recipient" />
  </TokenField>
);`,
};

export default doc;
