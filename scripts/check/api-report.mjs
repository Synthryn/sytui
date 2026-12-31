// The public API as types: every declaration an entry point of `@synthryn/sytui` exports, and every
// declaration of the package those mention, read from the built `.d.ts` files. The report is kept in
// the repository, so a change of a public signature shows in the diff that makes it.
//
// Every export has a release level, `@public` or `@beta` (docs/reference/stability.md): each entry
// file states one for its exports in its `@packageDocumentation` comment, and a declaration that
// differs carries its own tag in its doc comment.
//
//   node scripts/check/api-report.mjs            fails when the report differs from the build
//   node scripts/check/api-report.mjs --write    regenerates it

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PACKAGE = "packages/sytui";
const REPORT = `${PACKAGE}/api-report.txt`;
const { parseSync } = createRequire(posix.join(ROOT, PACKAGE, "package.json"))("oxc-parser");

/** A relative specifier of a declaration file as the declaration file it names. */
const declarationPath = (from, specifier) =>
  posix.join(posix.dirname(from), specifier.replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, "") + ".d.ts");

/** The release level `comment` states on a line of its own, if it states one. */
function levelOf(comment, where) {
  const levels = [...(comment ?? "").matchAll(/^[\s*]*@(public|beta)\b/gmu)].map(
    (match) => match[1],
  );
  if (levels.length > 1) throw new Error(`${where}: more than one release level`);
  return levels[0];
}

/** The release level of the entry point whose source file is at `path`. */
function entryLevel(specifier, path, read) {
  const { comments } = parseSync(path, read(path));
  const header = comments.find((comment) => comment.value.includes("@packageDocumentation"));
  const level = levelOf(header?.value, path);
  if (level === undefined) {
    throw new Error(
      `${specifier}: no release level; ${path} needs a comment with @packageDocumentation and @public or @beta`,
    );
  }
  return level;
}

/** The doc comment in front of the statement that starts at `start`. */
function docOf({ source, comments }, start) {
  const lead = comments.findLast((comment) => comment.end <= start);
  return lead !== undefined && source.slice(lead.end, start).trim() === "" ? lead.value : undefined;
}

/** The source of `node` without its comments; a `@deprecated` one stays as a marker. */
function textOf(module, node, start = node.start) {
  const { source, comments } = module;
  let text = "";
  let from = start;
  for (const comment of comments) {
    if (comment.start < from || comment.end > node.end) continue;
    text += source.slice(from, comment.start);
    if (comment.value.includes("@deprecated")) text += "/** @deprecated */";
    from = comment.end;
  }
  text += source.slice(from, node.end);
  const deprecated = docOf(module, start)?.includes("@deprecated");
  return (deprecated ? "/** @deprecated */\n" : "") + text.replaceAll(/\n\s*(?=\n)/gu, "");
}

/** The first name of a dotted one: `React` of `React.JSX.Element`. */
function baseOf(name) {
  const left = name?.left ?? name?.object;
  return left === null || left === undefined ? name : baseOf(left);
}

/** The names a declaration mentions: local ones, and members of `import("…")` types. */
function references(node, found = []) {
  if (Array.isArray(node)) {
    for (const entry of node) references(entry, found);
    return found;
  }
  if (typeof node !== "object" || node === null) return found;
  const named = (name) => {
    const base = baseOf(name);
    if (base?.type === "Identifier") found.push({ name: base.name });
  };
  if (node.type === "TSTypeReference") named(node.typeName);
  if (node.type === "TSInterfaceHeritage" || node.type === "TSClassImplements")
    named(node.expression);
  if (node.type === "ClassDeclaration") named(node.superClass);
  if (node.type === "TSTypeQuery") named(node.exprName);
  if (node.type === "TSImportType") {
    const member = baseOf(node.qualifier);
    const specifier = node.source?.value ?? node.argument?.literal?.value;
    if (member !== null && member !== undefined) found.push({ name: member.name, specifier });
  }
  for (const value of Object.values(node)) references(value, found);
  return found;
}

/**
 * The declarations, imports and exports of one declaration file. A declaration is
 * `{ path, name, parts, level }`, overloads and merged declarations being parts of one.
 */
function readModule(path, read) {
  const source = read(path);
  const { program, comments } = parseSync(path, source);
  const module = { source, comments, locals: new Map(), imports: new Map(), exports: [] };
  const declare = (statement, start) => {
    const names = (statement.declarations ?? [statement]).map((entry) => entry.id?.name);
    for (const name of names) {
      if (name === undefined) continue;
      const declaration = module.locals.get(name) ?? { path, name, parts: [] };
      const doc = docOf(module, start);
      if (!doc?.includes("@packageDocumentation"))
        declaration.level ??= levelOf(doc, `${path}: ${name}`);
      declaration.parts.push({
        text: textOf(module, statement, start),
        uses: references(statement),
      });
      module.locals.set(name, declaration);
    }
    return names;
  };
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      for (const entry of statement.specifiers) {
        module.imports.set(entry.local.name, {
          specifier: statement.source.value,
          name: entry.imported?.name ?? (entry.type === "ImportDefaultSpecifier" ? "default" : "*"),
        });
      }
    } else if (statement.type === "ExportAllDeclaration") {
      module.exports.push({
        all: statement.source.value,
        as: statement.exported?.name ?? null,
      });
    } else if (statement.type === "ExportDefaultDeclaration") {
      const local = statement.declaration.name ?? statement.declaration.id?.name;
      module.exports.push({ name: "default", local });
    } else if (statement.type !== "ExportNamedDeclaration") {
      declare(statement, statement.start);
    } else if (statement.declaration !== null) {
      for (const name of declare(statement.declaration, statement.start))
        module.exports.push({ name, local: name });
    } else {
      for (const entry of statement.specifiers) {
        module.exports.push({
          name: entry.exported.name,
          local: entry.local.name,
          from: statement.source?.value,
        });
      }
    }
  }
  return module;
}

function createResolver(read) {
  const modules = new Map();
  const moduleAt = (path) => {
    let module = modules.get(path);
    if (module === undefined) modules.set(path, (module = readModule(path, read)));
    return module;
  };
  const exported = new Map();
  /** Exported name to its declaration, or to the statement that takes it from another package. */
  function exportsOf(path) {
    let names = exported.get(path);
    if (names !== undefined) return names;
    exported.set(path, (names = new Map()));
    for (const entry of moduleAt(path).exports) {
      if (entry.all !== undefined) {
        const external = !entry.all.startsWith(".");
        if (entry.as !== null) {
          names.set(entry.as, { external: `export * as ${entry.as} from "${entry.all}"` });
        } else if (external) {
          names.set(`* from ${entry.all}`, { external: `export * from "${entry.all}"` });
        } else {
          for (const [name, found] of exportsOf(declarationPath(path, entry.all)))
            names.set(name, found);
        }
      } else if (entry.from !== undefined) {
        names.set(entry.name, imported(path, entry.from, entry.local));
      } else {
        names.set(entry.name, lookup(path, entry.local));
      }
    }
    return names;
  }
  function imported(path, specifier, name) {
    if (!specifier.startsWith(".")) return { external: `import { ${name} } from "${specifier}"` };
    if (name === "*") return { external: `import * from "${specifier}"` };
    const found = exportsOf(declarationPath(path, specifier)).get(name);
    if (found === undefined) throw new Error(`${path}: ${specifier} exports no ${name}`);
    return found;
  }
  /** What `name` means inside the file at `path`; undefined for a global. */
  function lookup(path, name) {
    const module = moduleAt(path);
    const local = module.locals.get(name);
    if (local !== undefined) return local;
    const from = module.imports.get(name);
    return from === undefined ? undefined : imported(path, from.specifier, from.name);
  }
  return { exportsOf, imported, lookup };
}

const textFor = (declaration) => declaration.parts.map((part) => part.text).join("\n");

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The report of the entry points `[specifier, declaration file, source file]`. */
export function apiReport(entries, read) {
  const { exportsOf, imported, lookup } = createResolver(read);
  const surface = entries.map(([specifier, path, source]) => [
    specifier,
    entryLevel(specifier, source, read),
    [...exportsOf(path)].toSorted(([a], [b]) => compare(a, b)),
  ]);
  const reached = new Set();
  const queue = surface.flatMap(([, , names]) => names.map(([, found]) => found));
  while (queue.length > 0) {
    const declaration = queue.pop();
    if (declaration?.parts === undefined || reached.has(declaration)) continue;
    reached.add(declaration);
    for (const part of declaration.parts) {
      for (const use of part.uses) {
        if (use.specifier === undefined) queue.push(lookup(declaration.path, use.name));
        else if (use.specifier.startsWith("."))
          queue.push(imported(declaration.path, use.specifier, use.name));
      }
    }
  }
  // Keyed by name, not by file, so that moving a declaration changes nothing. Two declarations of
  // one name are told apart by their order as text.
  const byName = Map.groupBy(reached, (declaration) => declaration.name);
  const keys = new Map();
  for (const [name, declarations] of byName) {
    declarations
      .toSorted((a, b) => compare(textFor(a), textFor(b)))
      .forEach((declaration, index) => {
        keys.set(declaration, index === 0 ? name : `${name} (${index + 1})`);
      });
  }
  const lines = ["# Public API of @synthryn/sytui. Generated: `pnpm run api:write`.", ""];
  for (const [specifier, level, names] of surface) {
    lines.push(`## ${specifier} (@${level})`, "");
    for (const [name, found] of names) {
      if (found === undefined) throw new Error(`${specifier}: ${name} has no declaration`);
      if (found.external !== undefined) lines.push(`${name}: ${found.external}`);
      else {
        const entry = keys.get(found) === name ? name : `${name}: ${keys.get(found)}`;
        const differs = found.level !== undefined && found.level !== level;
        lines.push(differs ? `${entry} @${found.level}` : entry);
      }
    }
    lines.push("");
  }
  lines.push("## Declarations", "");
  for (const [declaration, key] of [...keys].toSorted(([, a], [, b]) => compare(a, b)))
    lines.push(`### ${key}`, textFor(declaration), "");
  return lines.join("\n");
}

function packageEntries(read) {
  const manifest = JSON.parse(read(`${PACKAGE}/package.json`));
  return Object.entries(manifest.exports)
    .filter(([, target]) => typeof target === "object")
    .map(([name, target]) => [
      posix.join(manifest.name, name),
      posix.join(PACKAGE, target.types),
      posix.join(PACKAGE, "src", posix.basename(target.types, ".d.ts") + ".ts"),
    ]);
}

const readText = (path) => readFileSync(join(ROOT, path), "utf8");

function main(write) {
  const report = apiReport(packageEntries(readText), readText);
  if (write) {
    writeFileSync(join(ROOT, REPORT), report);
    return;
  }
  const kept = readText(REPORT);
  if (kept === report) return;
  const before = kept.split("\n");
  const after = report.split("\n");
  const at = after.findIndex((line, index) => line !== before[index]);
  const line = at < 0 ? after.length : at;
  const heading = after.slice(0, line + 1).findLast((entry) => entry.startsWith("##"));
  console.error(
    `${REPORT}:${line + 1}: the public API differs from the report, under "${heading}".\n` +
      `  report: ${before[line] ?? "(end)"}\n  build:  ${after[line] ?? "(end)"}\n` +
      "If the change is meant, run `pnpm run build:typescript && pnpm run api:write` and commit " +
      "the report; see docs/reference/stability.md before removing or renaming a public name.",
  );
  process.exitCode = 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.includes("--write"));
}
