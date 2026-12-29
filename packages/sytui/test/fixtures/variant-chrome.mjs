// Writes variant-chrome.json from the answers Chrome gave for each case of variant-cases.ts:
//   node variant-chrome.mjs <answers.jsonl>
// Each line of the input is one case, `{ id, seen }`, recorded by driving Chrome with Playwright
// over the page Tailwind styles. `seen` has one entry per phase or environment: `{ tt, any }` says
// whether the element holding "TT", or anything at all, was red, and null that Chrome could not be
// put in that environment.
import { readFileSync, writeFileSync } from "node:fs";

const [input] = process.argv.slice(2);
if (input === undefined) throw new Error("usage: node variant-chrome.mjs <answers.jsonl>");

const letter = (seen) => {
  if (seen === null) return "-";
  if (seen.tt) return "x";
  return seen.any ? "o" : ".";
};
const answers = {};
for (const line of readFileSync(input, "utf8").split("\n").filter(Boolean)) {
  const { id, seen } = JSON.parse(line);
  answers[id] = seen.map(letter).join("");
}
// A terminal always reports a mouse, so only the environment with that answer is compared.
for (const id of ["pointer-fine", "any-pointer-fine"]) answers[id] = answers[id].slice(1);
for (const id of ["pointer-none", "any-pointer-none"]) answers[id] = answers[id].slice(0, 1);
// Chrome hides :visited from scripts, so the recording has no answer for it.
answers.visited = "--";

writeFileSync(
  new URL("variant-chrome.json", import.meta.url),
  `${JSON.stringify(answers, null, 1)}\n`,
);
