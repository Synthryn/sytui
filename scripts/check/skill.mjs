// Keeps the agent skill true. Names: every component, entry point, size and variant name and command
// of the package is in the skill, and what the skill names exists. Habits: no sample of the skill or
// the guides does what the skill advises against, as the package's own lint plugin sees it. The type
// check of the same samples is `docs-examples.mjs`.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { libraryLooks } from "../../showcase/test/library-looks.ts";
import { entryPoints, moduleExports } from "../docs/exports.mjs";
import { readSource } from "../docs/source-files.mjs";
import { DOCUMENTS, SKILL_PAGES, withExampleDirectory, writeExamples } from "./docs-examples.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SKILL = "skills/sytui/SKILL.md";
const COMPONENTS = "skills/sytui/references/components.md";
/** Pages whose tables name things of another library in the first column. */
const MIGRATION = /\/from-[\w-]+\.md$/u;

const unique = (values) => [...new Set(values)];
const lookKeys = ({ component, prop, values }) =>
  values.map((value) => `${component} ${prop}="${value}"`);

/** The names the package has, read from its sources. */
export function readLibrary() {
  const entries = entryPoints();
  const seen = new Map();
  const modules = entries.map(([, path]) => moduleExports(path, readSource, seen));
  // The first entry is the package itself. Contexts and constants are for authors of components.
  const components = [...modules[0]]
    .filter(([name, { kind }]) => kind !== "type" && /^[A-Z][a-z]/u.test(name))
    .map(([name]) => name)
    .filter((name) => !name.endsWith("Context"));
  const usage = /const USAGE =([\s\S]*?);\n/u.exec(readSource("packages/sytui/src/cli.ts"))?.[1];
  return {
    entries: entries.map(([specifier]) => specifier),
    names: new Set(modules.flatMap((module) => [...module.keys()])),
    components,
    looks: [...libraryLooks()].flatMap(([component, looks]) =>
      looks
        .filter(({ values }) => values.length > 0)
        .map(({ name, values }) => ({ component, prop: name, values })),
    ),
    // `sytui apps|console` in the usage text is two commands.
    commands: unique(
      [...usage.matchAll(/\bsytui ([a-z][a-z|-]*)/gu)].flatMap((match) => match[1].split("|")),
    ),
    hasFile: (path) => existsSync(join(ROOT, path)),
  };
}

const spansOf = (text) => [...text.matchAll(/`([^`\n]+)`/gu)].map((match) => match[1]);

/** The name a code span is about: a component or its tag, a hook, or a function written with `()`. */
const nameIn = (span) =>
  /^<?([A-Z][a-z]\w*)(?=[\s/>]|$)/u.exec(span)?.[1] ??
  /^(use[A-Z]\w*|[a-z]\w*(?=\())/u.exec(span)?.[1];

/** The cells of every table row below the heading `title`, without the header and its rule. */
function tableBelow(page, title) {
  const section = page.split(/^## /mu).find((part) => part.startsWith(`${title}\n`)) ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) => line.split("|").slice(1, -1));
}

/** What the skill's `pages` (path to text) leave out of `library`, or name although it is not there. */
export function nameProblems(pages, library) {
  const problems = [];
  const skill = pages.get(SKILL);
  const components = pages.get(COMPONENTS);

  const described = new Set(spansOf(components));
  for (const name of library.components)
    if (!described.has(name)) problems.push(`${COMPONENTS}: ${name} is missing`);

  const listed = tableBelow(components, "Sizes and variants").flatMap(([prop, values, users]) =>
    spansOf(users).flatMap((component) =>
      lookKeys({ component, prop: spansOf(prop)[0], values: spansOf(values) }),
    ),
  );
  const actual = library.looks.flatMap(lookKeys);
  for (const key of actual)
    if (!listed.includes(key)) problems.push(`${COMPONENTS}: ${key} is missing`);
  for (const key of listed)
    if (!actual.includes(key)) problems.push(`${COMPONENTS}: ${key} does not exist`);

  for (const specifier of library.entries)
    if (!spansOf(skill).includes(specifier))
      problems.push(`${SKILL}: the entry point ${specifier} is missing`);
  for (const command of library.commands)
    if (!skill.includes(`sytui ${command}`))
      problems.push(`${SKILL}: the command sytui ${command} is missing`);

  for (const [path, text] of pages) {
    // Samples are type-checked, so only the prose needs its names looked up.
    const prose = text.replaceAll(/^```[\s\S]*?^```$/gmu, "");
    for (const line of prose.split("\n")) {
      const foreign = MIGRATION.test(path) && line.startsWith("|") ? line.split("|")[1] : "";
      for (const span of spansOf(line.slice(foreign.length))) {
        const name = nameIn(span);
        if (name !== undefined && !library.names.has(name))
          problems.push(`${path}: ${name} does not exist`);
      }
      for (const span of spansOf(foreign))
        if (library.names.has(span)) problems.push(`${path}: the package has its own ${span} now`);
    }
    for (const [, specifier] of text.matchAll(
      /(?<!node_modules\/)(@synthryn\/sytui(?:\/[\w-]+)*)(?![\w-])/gu,
    ))
      if (!library.entries.includes(specifier))
        problems.push(`${path}: the entry point ${specifier} does not exist`);
    for (const [, command] of text.matchAll(/(?:`|npx |^)sytui ([a-z][a-z-]*)/gmu))
      if (!library.commands.includes(command))
        problems.push(`${path}: the command sytui ${command} does not exist`);
    const files = [
      ...[...text.matchAll(/\b(?:docs|examples)\/[\w./-]+\.\w+/gu)].map(([file]) => file),
      ...[...prose.matchAll(/\]\((?!https?:)([^)#]+)/gu)].map(([, link]) =>
        posix.join(posix.dirname(path), link),
      ),
    ];
    for (const file of files)
      if (!library.hasFile(file)) problems.push(`${path}: ${file} does not exist`);
    const link = posix.relative(posix.dirname(SKILL), path);
    if (link.startsWith("references/") && !skill.includes(`](${link})`))
      problems.push(`${SKILL}: no link to ${link}`);
  }
  return unique(problems);
}

/** What the skill advises against and no lint rule can know to be wrong in every app. */
const ADVISED_AGAINST = [
  [
    /\b(?:bg|text|border|ring|outline)-(?:\[#|(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d)/u,
    "a fixed colour; use a theme token",
  ],
  [/process\.stdin|setRawMode/u, "reads the terminal beside the app"],
  [/\\x1b|\\u001b|\\u\{1b\}/iu, "writes an escape code by hand"],
  [/(?:ox|es)lint-disable|@ts-(?:nocheck|ignore|expect-error)/u, "switches a check off"],
];

/** A class the plugin does not know, which the sample declares in a theme of its own. */
function declaredBySample({ code, message }, source) {
  const token = /^"([^"]+)" is not a class/u.exec(message)?.[1];
  if (code !== "sytui(known-class)" || token === undefined) return false;
  return source.includes(`.${token} `) || source.includes(`--color-${token.replace(/^\w+-/u, "")}`);
}

/**
 * The habits in the samples of `documents`. A sample that exports `wrong` shows a mistake on
 * purpose: it is the one that has to be reported.
 */
export async function habitProblems(documents = DOCUMENTS, root = ROOT) {
  const plugin = join(ROOT, "packages/sytui/src/lint.ts");
  const { default: lint } = await import(pathToFileURL(plugin).href);
  return withExampleDirectory(root, (directory) => {
    const origins = writeExamples(documents, root, directory);
    const config = join(directory, "oxlint.json");
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [plugin],
        plugins: [],
        categories: { correctness: "off" },
        rules: lint.configs.recommended.rules,
      }),
    );
    const result = spawnSync(
      process.execPath,
      [
        join(ROOT, "node_modules/oxlint/bin/oxlint"),
        "-c",
        config,
        "--no-ignore",
        "--format",
        "json",
        ...Array.from(origins.keys(), (file) => basename(file)),
      ],
      { cwd: directory, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (result.error !== undefined) throw result.error;
    const found = new Map([...origins.keys()].map((file) => [file, []]));
    for (const { code, message, filename, labels } of JSON.parse(result.stdout).diagnostics) {
      // A plugin that fails to load or to run must not pass for a clean sample.
      if (!code?.startsWith("sytui(")) throw new Error(`the linter failed: ${message}`);
      const file = resolve(directory, filename);
      if (declaredBySample({ code, message }, origins.get(file).source)) continue;
      found.get(file).push({ line: labels[0].span.line, message });
    }
    for (const [file, { source }] of origins)
      for (const [index, text] of source.split("\n").entries())
        for (const [pattern, message] of ADVISED_AGAINST)
          if (pattern.test(text)) found.get(file).push({ line: index + 1, message });
    return [...origins].flatMap(([file, { document, line, source }]) => {
      const findings = found.get(file);
      if (!/^export const wrong\b/mu.test(source))
        return findings.map((each) => `${document}:${line + each.line - 1}: ${each.message}`);
      return findings.length > 0 ? [] : [`${document}:${line}: nothing reports this wrong sample`];
    });
  });
}

const invoked = process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1]));
if (invoked?.href === import.meta.url) {
  const library = readLibrary();
  const pages = new Map(SKILL_PAGES.map((path) => [path, readSource(path)]));
  const problems = [...nameProblems(pages, library), ...(await habitProblems())];
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  process.stdout.write(
    `skill: ${library.components.length} components, ${library.entries.length} entry points, ${problems.length} problems\n`,
  );
  if (problems.length > 0) process.exitCode = 1;
}
