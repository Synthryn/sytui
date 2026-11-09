import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createTailwindCompiler } from "../../packages/sytui/src/tailwind/compiler.ts";
import { encodeProgramRecord } from "../../packages/sytui/src/tailwind/contract.ts";

// Fixtures are produced by the shipped compiler, so the contract test pins that module.
const candidates = [
  "flex",
  "grid",
  "grid-cols-3",
  "col-span-2",
  "w-1/2",
  "p-4",
  "-mx-2",
  "text-wrap",
  "truncate",
  "bg-red-500/50",
  "bg-linear-to-r",
  "from-red-500",
  "to-blue-500",
  "rounded-full",
  "shadow-md",
  "hover:bg-red-500",
  "group-hover:flex",
  "peer-checked:flex",
  "aria-selected:flex",
  "data-[state=open]:flex",
  "md:flex",
  "@container",
  "@md:flex",
  "dark:bg-red-500",
  "motion-reduce:transition-none",
  "w-[20px]",
  "grid-cols-[1fr_2fr]",
  "focus-visible:flex",
  "hover:focus:flex",
  "p-4!",
  "[color:rebeccapurple]",
  "ring-2",
  "ring-red-500",
  "shadow-red-500/50",
  "space-x-2",
  "divide-y",
  "*:p-2",
  "**:text-sm",
  "has-[:checked]:bg-blue-50",
  "in-focus:opacity-100",
  "open:block",
];
const root = resolve(import.meta.dirname, "../..");
const compiler = await createTailwindCompiler();
const { records, unknown, unsupported } = compiler.compileClasses(candidates.join(" "));
if (unknown.length > 0 || unsupported.length > 0) {
  throw new Error(
    `Fixture candidates not representable: ${JSON.stringify({ unknown, unsupported })}`,
  );
}
const directory = resolve(root, "packages/sytui/test/fixtures/tailwind-records");
mkdirSync(directory, { recursive: true });
for (const [index, candidate] of candidates.entries()) {
  const programs = records
    .filter((record) => record.candidate === candidate)
    .map((record) => ({
      record,
      wireHex: Buffer.from(encodeProgramRecord(record)).toString("hex"),
    }));
  const fixture = { revision: "0.4", candidate, css: compiler.css, programs };
  writeFileSync(
    resolve(directory, `${String(index + 1).padStart(2, "0")}.json`),
    `${JSON.stringify(fixture, null, 2)}\n`,
  );
}
