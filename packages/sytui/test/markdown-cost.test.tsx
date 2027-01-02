import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown, type MarkdownProps } from "../src/components/markdown/index.ts";
import type { DirectInstance } from "../src/react/index.ts";
import { isWithin } from "../src/react/direct/amounts.ts";
import { Load, type Amounts } from "../src/react/direct/load.ts";
import { instanceOfHandle } from "../src/react/direct/public-instance.ts";
import { RoomSharing, type Sharer } from "../src/react/direct/room-sharing.ts";
import { mount, unmountAll } from "./components/support.ts";

const code = `import { a } from "b";

export function add(left: number, right = \`x\${1 + 2}\`): number {
\t// a comment, with words
\treturn left >= 0 ? left + right : -1e3; /* done */
}
`;

/** Each with how many times more than it takes it may count as. */
const TEXTS: readonly (readonly [string, string, number, Partial<MarkdownProps>?])[] = [
  ["paragraphs", "Some **bold *both* text**, `code`, ~~gone~~ and\nmore  \nlines.\n\nNext", 1],
  ["headings", "# One\n\n## Two `code`\n\n###### Six", 1, { scaleHeadings: 1 }],
  ["lists", "- one\n- two\n  1. three\n  2. four\n\n     more\n\n- [x] done\n- [ ] open", 1.1],
  ["deep lists", "- a\n  - b\n    - c\n      - d\n        - e\n          - f **g**", 1],
  ["quotes", "> quote **b**\n>\n> > inner\n\n> [!NOTE]\n> text\n\n---", 1],
  ["links", '[a](https://a.b) <https://c.d> [x](js:no) ![pic](https://e.f "t")', 1.1],
  ["footnotes", "One[^a] and[^b].\n\n[^a]: first\n\n[^b]: second\n\n    more", 1],
  ["a table", "| a | **b** |\n|:-:|---|\n| 1 | `two` |\n| [l](https://a.b) | |", 1.7],
  ["a wide table", `|${" head |".repeat(9)}\n|${"---|".repeat(9)}\n|${" cell |".repeat(9)}`, 2],
  ["code", `\`\`\`ts\n${code}\`\`\``, 2],
  ["code in a list", `- a\n\n  \`\`\`json\n  { "a": [1, 2.5, null], "b": "c" }\n  \`\`\``, 2],
  ["code of no language", `\`\`\`\n${code}\`\`\``, 2],
  ["much code", `\`\`\`sh\n${"echo $HOME | wc -l && ls\n".repeat(700)}\`\`\``, 2.5],
  ["numbered code", `\`\`\`ts\n${code}\`\`\``, 2, { codeBlock: { lineNumbers: true, tabSize: 8 } }],
];

/** What is mounted in `instance`, as if it were new. */
function weigh(instance: DirectInstance, load: Load): void {
  for (const child of instance.children) {
    load.add(child, "new");
    weigh(child, load);
  }
}

/** What `text` was thought to take, and what it takes. */
function taken(text: Sharer | undefined): { need: Amounts; load: Load } {
  const root = text?.root;
  const instance = root === undefined || root === null ? undefined : instanceOfHandle(root);
  const need = text?.drawn?.need;
  if (instance === undefined || need === undefined) throw new Error("nothing was drawn");
  const load = new Load();
  weigh(instance, load);
  return { need, load };
}

describe("what a Markdown is thought to take", () => {
  afterEach(unmountAll);

  for (const [route, options] of [
    ["cells", { columns: 80 }],
    ["narrow cells", { columns: 14 }],
    ["pixels", { columns: 80, renderer: "kitty" }],
  ] as const)
    for (const [name, source, most, props] of TEXTS)
      it(`is no less than what is mounted, and not much more: ${name}, ${route}`, async () => {
        const add = vi.spyOn(RoomSharing.prototype, "add");
        await mount(h(Markdown, { ...props, source }), options);
        const { need, load } = taken(add.mock.calls[0]?.[0]);
        const { elements, text: bytes, context, records, sent } = load;
        expect(need).toSatisfy(
          () => isWithin({ elements, text: bytes, context, records, sent }, need),
          `is at least ${JSON.stringify({ elements, text: bytes, context, records, sent })}`,
        );
        // What only some code blocks have around them.
        const spare = source.split("```").length * 7;
        expect(need.elements - spare).toBeLessThanOrEqual(elements * most);
      });
});
