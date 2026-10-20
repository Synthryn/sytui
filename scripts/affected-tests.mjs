import { createRequire } from "node:module";
import {
  readFileSync,
  realpathSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  openSync,
  closeSync,
  statSync,
} from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";

const compareStrings = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export function safePath(root, input) {
  root = realpathSync(root);
  if (typeof input !== "string" || !input || input.includes("\0"))
    throw new Error("invalid changed path");
  const absolute = resolve(root, input);
  const inside = (path) => {
    const rel = relative(root, path);
    return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
  };
  if (!inside(absolute) || absolute === root) throw new Error(`path outside repository: ${input}`);
  let ancestor = absolute;
  while (!existsSync(ancestor)) {
    try {
      if (lstatSync(ancestor).isSymbolicLink()) throw new Error(`unresolved symlink: ${input}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    ancestor = dirname(ancestor);
  }
  if (!inside(realpathSync(ancestor))) throw new Error(`symlink escapes repository: ${input}`);
  return relative(root, absolute);
}

export function statusPaths(text) {
  const records = text.split("\0");
  const paths = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (record.length < 4 || record[2] !== " ") throw new Error("invalid git status record");
    paths.push(record.slice(3));
    if (/[RC]/u.test(record.slice(0, 2))) {
      const original = records[++i];
      if (!original) throw new Error("missing rename endpoint");
      paths.push(original);
    }
  }
  return paths;
}

export function diffPaths(text) {
  const records = text.split("\0").filter(Boolean);
  const paths = [];
  for (let i = 0; i < records.length; i++) {
    const status = records[i];
    const count = /^[RC]/u.test(status) ? 2 : 1;
    if (!/^[ACDMRTUXB][0-9]*$/u.test(status)) throw new Error("invalid git diff status");
    for (let j = 0; j < count; j++) {
      const path = records[++i];
      if (path === undefined) throw new Error("missing git diff path");
      paths.push(path);
    }
  }
  return paths;
}

// Only conventional documentation paths are non-behavioral; fixtures/assets are never exempt.
export function documentationPath(path) {
  return (
    (/^(?:README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE)(?:\.(?:md|txt|rst))?$/u.test(path) ||
      /^docs\/.*\.(?:md|txt)$/u.test(path)) &&
    !/(?:^|\/)(?:fixtures?|assets?)(?:\/|$)/u.test(path)
  );
}

function localModuleCandidates(importer, specifier) {
  const base = resolve(dirname(importer), specifier);
  const extensions = [".ts", ".tsx", ".js", ".mjs", ".cjs"];
  const emittedExtension = [".js", ".mjs", ".cjs"].includes(extname(base));
  const extensionless = emittedExtension ? base.slice(0, -extname(base).length) : base;
  return [
    base,
    ...extensions.map((extension) => extensionless + extension),
    ...extensions.map((extension) => join(base, "index" + extension)),
  ];
}

export function setupFileOwners(root, changed, configs) {
  root = realpathSync(root);
  const changedFiles = new Set(changed.map((path) => safePath(root, path)));
  const owners = new Set();
  for (const config of configs) {
    const safeConfig = safePath(root, config);
    const result = parseSync(safeConfig, readFileSync(resolve(root, safeConfig), "utf8"));
    if (result.errors.length > 0) throw new Error(`setup file parsing failed: ${safeConfig}`);
    const setupRequests = [];
    const collectLiterals = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "Literal" && typeof node.value === "string") setupRequests.push(node.value);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) for (const child of value) collectLiterals(child);
        else if (value && typeof value === "object") collectLiterals(value);
      }
    };
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (
        node.type === "Property" &&
        ((node.key?.type === "Identifier" && node.key.name === "setupFiles") ||
          (node.key?.type === "Literal" && node.key.value === "setupFiles"))
      )
        collectLiterals(node.value);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) for (const child of value) visit(child);
        else if (value && typeof value === "object") visit(value);
      }
    };
    visit(result.program);
    if (
      setupRequests.some(
        (specifier) =>
          specifier.startsWith(".") &&
          localModuleCandidates(resolve(root, safeConfig), specifier)
            .filter((path) => existsSync(path))
            .map((path) => safePath(root, path))
            .some((path) => changedFiles.has(path)),
      )
    )
      owners.add(dirname(safeConfig));
  }
  return [...owners].toSorted(compareStrings);
}

export function importingTests(root, changed, scanFiles) {
  root = realpathSync(root);
  const files = [...new Set(scanFiles.map((path) => safePath(root, path)))].toSorted(
    compareStrings,
  );
  const fileSet = new Set(files);
  const importers = new Map(files.map((path) => [path, new Set()]));
  const issues = new Map(files.map((path) => [path, []]));
  const computedImportIssues = [];
  for (const importer of files) {
    const source = readFileSync(resolve(root, importer), "utf8");
    const result = parseSync(importer, source);
    if (result.errors.length > 0) throw new Error(`static import parsing failed: ${importer}`);
    const dynamicRequests = [];
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "ImportExpression") {
        if (node.source?.type === "Literal" && typeof node.source.value === "string")
          dynamicRequests.push(node.source.value);
        else computedImportIssues.push(`computed import: ${importer}`);
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) for (const child of value) visit(child);
        else if (value && typeof value === "object") visit(value);
      }
    };
    visit(result.program);
    const requests = [
      ...result.module.staticImports.map((entry) => entry.moduleRequest.value),
      ...result.module.staticExports.flatMap((entry) =>
        entry.entries.flatMap((item) => (item.moduleRequest ? [item.moduleRequest.value] : [])),
      ),
      ...dynamicRequests,
    ];
    for (const specifier of requests) {
      if (!specifier.startsWith(".")) continue;
      const target = localModuleCandidates(resolve(root, importer), specifier)
        .filter((path) => existsSync(path))
        .map((path) => safePath(root, path))
        .find((path) => fileSet.has(path));
      if (target) importers.get(target).add(importer);
      else issues.get(importer).push(`unresolved relative import in helper graph: ${importer}`);
    }
  }
  const affected = new Set(changed.map((path) => safePath(root, path)));
  const queue = [...affected];
  for (let index = 0; index < queue.length; index++) {
    for (const importer of importers.get(queue[index]) ?? []) {
      if (affected.has(importer)) continue;
      affected.add(importer);
      queue.push(importer);
    }
  }
  const reasons = [
    ...computedImportIssues,
    ...[...affected].flatMap((path) => issues.get(path) ?? []),
  ].toSorted(compareStrings);
  return {
    files: [...affected]
      .filter((path) => /(?:^|\/)test\/.*\.test\.tsx?$/u.test(path))
      .toSorted(compareStrings),
    reachableFiles: [...affected].toSorted(compareStrings),
    broaderQualificationRequired: reasons.length > 0,
    reasons: [...new Set(reasons)].toSorted(compareStrings),
  };
}

export async function relatedTests(request) {
  const root = realpathSync(request.root);
  const require = createRequire(resolve(root, "package.json"));
  const { createVitest, parseAst } = await import(
    pathToFileURL(require.resolve("vitest/node")).href
  );
  const Vite = await import(pathToFileURL(require.resolve("vite")).href);
  const selected = new Set();
  const reachable = new Set(
    [...request.changed, ...(request.scanFiles ?? [])].map((file) => safePath(root, file)),
  );
  const problems = [];
  for (const config of request.configs) {
    safePath(root, config);
    const projectRoot = dirname(resolve(root, config));
    const previousCwd = process.cwd();
    process.chdir(projectRoot);
    let ctx;
    try {
      ctx = await createVitest(
        "test",
        {
          root: projectRoot,
          config: resolve(root, config),
          related: request.changed.map((p) => resolve(root, safePath(root, p))),
          configLoader: "native",
          watch: false,
          run: true,
          cache: false,
          maxWorkers: 1,
          fileParallelism: false,
        },
        { cacheDir: request.cacheDir },
      );
      const specs = await ctx.getRelevantTestSpecifications();
      for (const spec of specs) {
        selected.add(safePath(root, spec.moduleId));
        const graph = spec.project.vite.environments.ssr.moduleGraph;
        const queue = [...(graph.getModulesByFile(spec.moduleId) ?? [])];
        const seen = new Set();
        for (let index = 0; index < queue.length; index++) {
          const module = queue[index];
          if (seen.has(module)) continue;
          seen.add(module);
          if (module.file && !module.file.includes("/node_modules/"))
            reachable.add(safePath(root, module.file));
          for (const imported of module.importedModules) queue.push(imported);
          if (seen.size > 5000)
            throw new Error("affected graph exceeds supported bounded selection");
        }
      }
    } finally {
      try {
        if (ctx) await ctx.close();
      } finally {
        process.chdir(previousCwd);
      }
    }
  }
  for (const file of [...reachable].toSorted(compareStrings)) {
    const safe = safePath(root, file);
    if (!/\.(?:ts|tsx|js|mjs|cjs)$/u.test(safe)) {
      problems.push(`unsupported reachable input: ${safe}`);
      continue;
    }
    const loader = safe.endsWith(".tsx") ? "tsx" : safe.endsWith(".ts") ? "ts" : "js";
    const transformed = await Vite.transformWithEsbuild(
      readFileSync(resolve(root, safe), "utf8"),
      safe,
      { loader },
    );
    const ast = parseAst(transformed.code);
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      const specifier =
        node.type === "ImportDeclaration" ||
        node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration"
          ? node.source?.value
          : node.type === "ImportExpression" && node.source?.type === "Literal"
            ? node.source.value
            : undefined;
      if (
        typeof specifier === "string" &&
        (specifier.startsWith(".") || isAbsolute(specifier) || specifier.startsWith("file:"))
      ) {
        try {
          if (specifier.startsWith("file:")) throw new Error("file URL loading");
          safePath(root, resolve(dirname(resolve(root, safe)), specifier));
        } catch {
          problems.push(`external local import: ${safe}`);
        }
      }
      if (
        node.type === "ImportDeclaration" &&
        [
          "node:fs",
          "node:fs/promises",
          "fs",
          "fs/promises",
          "node:child_process",
          "child_process",
        ].includes(node.source?.value)
      )
        problems.push(`filesystem or subprocess coupling: ${safe}`);
      if (
        node.type === "ImportExpression" &&
        (node.source?.type !== "Literal" || typeof node.source.value !== "string")
      )
        problems.push(`computed import: ${safe}`);
      if (
        node.type === "CallExpression" &&
        node.callee?.type === "Identifier" &&
        ["require", "createRequire"].includes(node.callee.name)
      )
        problems.push(`runtime require: ${safe}`);
      if (node.type === "MemberExpression" && node.object?.type === "MetaProperty")
        problems.push(`import.meta-dependent loading: ${safe}`);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) for (const child of value) visit(child);
        else if (value && typeof value === "object") visit(value);
      }
    };
    visit(ast);
  }
  return {
    files: [...selected].toSorted(compareStrings),
    reachableFiles: [...reachable].toSorted(compareStrings),
    broaderQualificationRequired: problems.length > 0,
    reasons: [...new Set(problems)].toSorted(compareStrings),
  };
}

if (process.argv[2] === "--select") {
  try {
    const request = JSON.parse(readFileSync(0, "utf8"));
    console.log("AFFECTED_SELECTION=" + JSON.stringify(await relatedTests(request)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}

export function runBounded(command, args, options = {}) {
  const env = { ...(options.env ?? process.env) };
  delete env.NODE_TEST_CONTEXT;
  const temporary = mkdtempSync(join(tmpdir(), "affected-command-"));
  const outputPath = join(temporary, "stdout");
  const errorPath = join(temporary, "stderr");
  const outputFd = openSync(outputPath, "w");
  const errorFd = openSync(errorPath, "w");
  let result;
  try {
    result = spawnSync(command, args, {
      cwd: options.cwd,
      env,
      input: options.input,
      stdio: ["pipe", outputFd, errorFd],
      encoding: "utf8",
      shell: false,
      detached: process.platform !== "win32",
      timeout: options.timeout ?? 120000,
      killSignal: "SIGKILL",
    });
  } finally {
    closeSync(outputFd);
    closeSync(errorFd);
  }
  try {
    let descendants = false;
    if (result.pid && process.platform !== "win32") {
      try {
        process.kill(-result.pid, 0);
        descendants = true;
        process.kill(-result.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    if (statSync(outputPath).size > 2 * 1024 * 1024 || statSync(errorPath).size > 2 * 1024 * 1024)
      throw new Error("command output exceeded supported receipt size");
    const stdout = readFileSync(outputPath, "utf8");
    const stderr = readFileSync(errorPath, "utf8");
    if (result.error || result.signal || result.status !== 0 || descendants)
      throw new Error(
        `command failed or cleanup incomplete: ${command}; status=${result.status}; signal=${result.signal}; error=${result.error?.message ?? "none"}; descendants=${descendants}\n${stderr.slice(-8192)}`,
      );
    return stdout;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

// The existing selected-test runner owns its deadline and detached children; never kill its cleanup owner.
export function runSelectedSupervisor(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    env: process.env,
    stdio: "inherit",
    shell: false,
  });
  if (result.error || result.signal || result.status !== 0)
    throw new Error(
      `selected supervisor failed: ${result.error?.message ?? result.signal ?? result.status}`,
    );
}

export function selectTests(root, configs, changed, scanFiles) {
  const cacheDir = mkdtempSync(join(tmpdir(), "affected-selection-"));
  try {
    const output = runBounded(process.execPath, [fileURLToPath(import.meta.url), "--select"], {
      cwd: root,
      timeout: 30000,
      input: JSON.stringify({ root, configs, changed, scanFiles, cacheDir }),
    });
    const line = output
      .split("\n")
      .find((candidate) => candidate.startsWith("AFFECTED_SELECTION="));
    if (!line) throw new Error("resolver returned no selection receipt");
    return JSON.parse(line.slice("AFFECTED_SELECTION=".length));
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

export function sourceFiles(root, directories) {
  const files = [];
  const walk = (directory) => {
    if (!existsSync(resolve(root, directory))) return;
    for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true }).toSorted(
      (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    )) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink())
        throw new Error(`source symlink requires broader qualification: ${path}`);
      if (
        entry.isDirectory() &&
        !["node_modules", "dist", ".git", ".worktrees", ".cache"].includes(entry.name)
      )
        walk(path);
      else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/u.test(path))
        files.push(safePath(root, path));
    }
  };
  for (const directory of directories) walk(directory);
  return [...new Set(files)].toSorted(compareStrings);
}
