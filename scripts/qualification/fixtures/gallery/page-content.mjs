// Page 11: Markdown, CodeBlock, Diff.
import { CodeBlock, Diff, Markdown } from "sytui/ui";
import { row } from "./util.mjs";

const MARKDOWN = [
  "# Release notes",
  "",
  "Ships **faster** rendering with `inline code` and a [link](https://example.com).",
  "",
  "- Kitty graphics route",
  "- Cell fallback route",
  "",
  "> Quoted guidance for operators.",
].join("\n");
const CODE = [
  "export function greet(name: string): string {",
  "  const trimmed = name.trim();",
  "  return `Hello, ${trimmed}!`;",
  "}",
].join("\n");
const PATCH = [
  "--- a/app.ts",
  "+++ b/app.ts",
  "@@ -1,3 +1,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " export { a, b };",
].join("\n");

export const contentPage = {
  title: "11 Markdown, CodeBlock, Diff",
  render: () => [
    row(
      [
        Markdown({ source: MARKDOWN, label: "notes" }),
        CodeBlock({ code: CODE, language: "ts", showLineNumbers: true, columns: 56 }),
      ],
      4,
    ),
    Diff({ patch: PATCH, label: "diff" }),
  ],
};
