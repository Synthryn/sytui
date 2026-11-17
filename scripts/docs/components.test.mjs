import assert from "node:assert/strict";
import test from "node:test";
import { renderNav, renderPage, renderPages, replaceNav } from "./components.mjs";

const doc = (name, extra = {}) => ({
  name,
  slug: name.toLowerCase(),
  group: "Actions",
  description: `${name} does a thing. It does it well.`,
  source: "const Demo = () => <div />;",
  props: [{ name: "kind", type: '"a" | "b"', default: '"a"', description: "Which one." }],
  renderProps: [],
  dataAttributes: [],
  keys: [{ key: "Enter", action: "Presses." }],
  a11y: { role: "button", name: "its label", states: ["disabled"], notes: [] },
  ...extra,
});

void test("a page carries description, example, escaped props, keys and accessibility", () => {
  const page = renderPage(doc("Button"));
  assert.match(page, /^# Button\n/u);
  assert.match(page, /```tsx\nconst Demo = \(\) => <div \/>;\n```/u);
  assert.match(page, /\| `kind` \| `"a" \\\| "b"` \| `"a"` \| Which one\. \|/u);
  assert.match(page, /\| Enter \| Presses\. \|/u);
  assert.match(page, /- States: disabled/u);
});

void test("parts become sections of their parent's page, listed in its anatomy", () => {
  const page = renderPage(doc("Menu", { parts: [doc("MenuItem")] }));
  assert.match(page, /## Anatomy\n\n- `MenuItem`: /u);
  assert.match(page, /\n## MenuItem\n/u);
});

void test("one page per registry entry plus an index; the nav block replaces only its markers", () => {
  const docs = [doc("Button")];
  assert.deepEqual(Object.keys(renderPages(docs, ["Actions"])), [
    "components/index.md",
    "components/button.md",
  ]);
  const block = renderNav(docs, ["Actions"]);
  const other = renderNav([doc("Link")], ["Actions"]);
  assert.equal(replaceNav(`a\n${other}\nb`, block), `a\n${block}\nb`);
});
