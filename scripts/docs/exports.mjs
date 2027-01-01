// The reference of public names: what each entry point of the package exports, read from the
// sources, with the first sentence of the comment on each declaration.
import { createRequire } from "node:module";
import { posix } from "node:path";
import { readSource, ROOT } from "./source-files.mjs";

const PACKAGE = "packages/sytui";
const { parseSync } = createRequire(posix.join(ROOT, PACKAGE, "package.json"))("oxc-parser");

const KINDS = {
  FunctionDeclaration: "function",
  TSDeclareFunction: "function",
  ClassDeclaration: "class",
  VariableDeclaration: "value",
  TSInterfaceDeclaration: "type",
  TSTypeAliasDeclaration: "type",
  TSModuleDeclaration: "namespace",
  TSEnumDeclaration: "enum",
};

/** The first sentence of a doc comment, on one line. */
export function firstSentence(comment) {
  const text = comment
    .split("\n")
    .map((line) => line.replace(/^\s*\*+ ?/u, "").trim())
    .join("\n")
    .split(/\n\s*\n|\n@|^@/mu)[0]
    .replaceAll(/\{@link\s+([^}|]+?)(?:\s*\|[^}]*)?\}/gu, "`$1`")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return /^.*?[.!?](?=\s+[A-Z`]|$)/u.exec(text)?.[0] ?? text;
}

/** Exported name to `{ kind, text }` of the module at `path`, following re-exports. */
export function moduleExports(path, read = readSource, seen = new Map()) {
  const known = seen.get(path);
  if (known !== undefined) return known;
  const exports = new Map();
  seen.set(path, exports);
  const source = read(path);
  const { program, comments } = parseSync(path, source);
  const docOf = (start) => {
    const comment = comments.findLast((entry) => entry.end <= start);
    return comment?.type === "Block" &&
      comment.value.startsWith("*") &&
      source.slice(comment.end, start).trim() === ""
      ? firstSentence(comment.value)
      : "";
  };
  const resolve = (specifier) => posix.join(posix.dirname(path), specifier);
  const declared = new Map();
  const imported = new Map();
  const declare = (statement, start) => {
    const kind = KINDS[statement.type];
    if (kind === undefined) return [];
    const names = (statement.declarations ?? [statement]).map((entry) => entry.id.name);
    for (const name of names) {
      // Of several declarations of a name, the overloads of a function, the first one says what it is.
      if (!declared.get(name)?.text) declared.set(name, { kind, text: docOf(start) });
    }
    return names;
  };
  const from = (specifier, name) => {
    if (!specifier.startsWith(".")) return { kind: "re-export", text: `From \`${specifier}\`.` };
    const found = moduleExports(resolve(specifier), read, seen).get(name);
    if (found === undefined) throw new Error(`${path}: ${specifier} exports no ${name}`);
    return found;
  };
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      for (const entry of statement.specifiers)
        imported.set(entry.local.name, [statement.source.value, entry.imported?.name]);
    } else if (statement.type !== "ExportNamedDeclaration") declare(statement, statement.start);
  }
  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      const specifier = statement.source.value;
      if (statement.exported !== null)
        exports.set(statement.exported.name, { kind: "namespace", text: docOf(statement.start) });
      else
        for (const [name, entry] of moduleExports(resolve(specifier), read, seen))
          exports.set(name, entry);
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    if (statement.declaration !== null) {
      for (const name of declare(statement.declaration, statement.start))
        exports.set(name, declared.get(name));
      continue;
    }
    for (const entry of statement.specifiers) {
      const local = entry.local.name;
      const specifier = statement.source?.value;
      const found =
        specifier !== undefined
          ? from(specifier, local)
          : (declared.get(local) ?? from(...imported.get(local)));
      exports.set(entry.exported.name, found);
    }
  }
  return exports;
}

/** Entry point to source module, from the package's `exports` map; JSX runtimes are the compiler's. */
export function entryPoints(read = readSource) {
  const manifest = JSON.parse(read(`${PACKAGE}/package.json`));
  return Object.entries(manifest.exports)
    .filter(([name, target]) => typeof target === "object" && !name.includes("jsx"))
    .map(([name, target]) => [
      posix.join(manifest.name, name),
      `${PACKAGE}/${target.types.replace("./dist/", "src/").replace(/\.d\.ts$/u, ".ts")}`,
    ]);
}

export function renderExports(read = readSource) {
  const seen = new Map();
  const tables = entryPoints(read).flatMap(([specifier, path]) => [
    `## ${specifier}`,
    "",
    "| Name | Kind | What it is |",
    "| --- | --- | --- |",
    ...[...moduleExports(path, read, seen)]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(
        ([name, { kind, text }]) => `| \`${name}\` | ${kind} | ${text.replaceAll("|", "\\|")} |`,
      ),
    "",
  ]);
  return [
    "# Public names",
    "",
    "Every name an entry point of the package exports, generated from the source by",
    "`scripts/docs/reference.mjs`. These are the public API (see",
    "[Support and stability](stability.md#compatibility)); anything not listed here is internal.",
    "",
    ...tables,
  ].join("\n");
}
