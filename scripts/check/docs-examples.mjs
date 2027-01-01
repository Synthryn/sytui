// Type-checks every `ts` and `tsx` fenced block in the user documentation against the package
// source, so a sample cannot name an export or a prop that does not exist. A block that is a
// deliberate fragment carries `<!-- docs-example: skip -->` on the last non-blank line before its fence.
import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
/** The pages of the agent skill, as paths from the repository root. */
export const SKILL_PAGES = Object.freeze(
  globSync("skills/**/*.md", { cwd: ROOT })
    .map((path) => path.replaceAll(sep, "/"))
    .toSorted(),
);
const SKIP_MARKER = "<!-- docs-example: skip -->";

export const DOCUMENTS = Object.freeze([
  "packages/sytui/README.md",
  "docs/getting-started.md",
  "docs/guides/api.md",
  "docs/guides/product-guide.md",
  "docs/guides/worked-apps.md",
  "docs/guides/sizing.md",
  "docs/guides/markdown.md",
  "docs/guides/css.md",
  "docs/guides/testing-ci.md",
  "docs/guides/running-programs.md",
  "docs/guides/updating-from-outside.md",
  "docs/guides/serving-over-ssh.md",
  "docs/guides/from-ink.md",
  "docs/guides/from-web.md",
  "README.md",
  ...SKILL_PAGES,
]);

/** The `ts`/`tsx` fenced blocks of one Markdown source, with the line each starts on. */
export function extractExamples(markdown) {
  const lines = markdown.split("\n");
  const examples = [];
  let open = null;
  for (const [index, line] of lines.entries()) {
    if (open === null) {
      const fence = /^```(tsx|ts)\s*$/u.exec(line);
      if (fence === null) continue;
      const before = lines.slice(0, index).findLast((earlier) => earlier.trim() !== "");
      const skipped = before?.trim() === SKIP_MARKER;
      open = { language: fence[1], line: index + 2, skipped, source: [] };
    } else if (line.trimEnd() === "```") {
      examples.push({ ...open, source: `${open.source.join("\n")}\n` });
      open = null;
    } else {
      open.source.push(line);
    }
  }
  if (open !== null)
    throw new Error(`unterminated ${open.language} block at line ${open.line - 1}`);
  return examples;
}

/**
 * Writes the samples of `documents` that are not skipped into `directory`, one file each. Returns
 * what each file, by its absolute path, came from: the document, the line and the source.
 */
export function writeExamples(documents, root, directory) {
  const origins = new Map();
  for (const document of documents) {
    const examples = extractExamples(readFileSync(join(root, document), "utf8"));
    for (const [index, { language, line, skipped, source }] of examples.entries()) {
      if (skipped) continue;
      const name = `${document.replaceAll(/[^a-z0-9]+/giu, "-")}-${index + 1}.${language}`;
      const file = resolve(directory, name);
      // `export {}` keeps each sample a module, so samples do not share one global scope.
      writeFileSync(file, `${source}export {};\n`);
      origins.set(file, { document, line, source });
    }
  }
  return origins;
}

/** Calls `work` with a directory for samples below `root`, where they find its packages. */
export function withExampleDirectory(root, work) {
  const cache = join(root, ".cache");
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(join(cache, "docs-examples-"));
  try {
    return work(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Compiles the checked examples of `documents` and returns one message per diagnostic, each
 * naming the Markdown file and line. `root` holds the documents and the package source.
 */
export function checkExamples(documents = DOCUMENTS, root = ROOT) {
  return withExampleDirectory(root, (directory) => {
    const origins = writeExamples(documents, root, directory);
    // Samples that test an app import it from `./app.tsx`; this stands in for the reader's file.
    writeFileSync(
      join(directory, "app.tsx"),
      "export function App() {\n  return <span>app</span>;\n}\n",
    );
    writeFileSync(
      join(directory, "tsconfig.json"),
      JSON.stringify({
        extends: relative(directory, join(root, "tsconfig.sytui.json")),
        compilerOptions: { noUnusedLocals: false, noUnusedParameters: false },
        include: ["*.ts", "*.tsx"],
        exclude: [],
      }),
    );
    const compiler = join(root, "node_modules/.bin/tsc");
    const result = spawnSync(compiler, ["-p", directory, "--noEmit", "--pretty", "false"], {
      cwd: directory,
      encoding: "utf8",
    });
    if (result.error !== undefined) throw result.error;
    const failures = [];
    const unplaced = [];
    for (const line of `${result.stdout}${result.stderr}`.split("\n")) {
      const match = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/u.exec(line);
      const origin = match === null ? undefined : origins.get(resolve(directory, match[1]));
      if (match !== null && origin !== undefined) {
        failures.push(
          `${origin.document}:${origin.line + Number(match[2]) - 1}: ${match[3]} ${match[4]}`,
        );
      } else if (line.trim() !== "") {
        unplaced.push(line);
      }
    }
    if (result.status !== 0 && failures.length === 0) {
      throw new Error(`the compiler failed outside the samples:\n${unplaced.join("\n")}`);
    }
    return { checked: origins.size, failures };
  });
}

const invoked = process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1]));
if (invoked?.href === import.meta.url) {
  const { checked, failures } = checkExamples();
  for (const failure of failures) process.stderr.write(`${failure}\n`);
  process.stdout.write(`docs-examples: ${checked} samples, ${failures.length} diagnostics\n`);
  if (failures.length > 0) process.exitCode = 1;
}
