import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import type { PathLike } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, vi } from "vitest";
import { generateSytuiStarter, type SytuiStarterOptions } from "../src/starter.ts";
import plugin from "../src/lint.ts";
import { VERSION } from "../src/runtime/version.ts";

interface FsHooks {
  rename: ((target: unknown) => void) | undefined;
  write: (() => void) | undefined;
}

const hooks = vi.hoisted((): FsHooks => ({ rename: undefined, write: undefined }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    renameSync: (source: PathLike, target: PathLike) => {
      hooks.rename?.(target);
      return actual.renameSync(source, target);
    },
    writeFileSync: (...arguments_: Parameters<typeof actual.writeFileSync>) => {
      hooks.write?.();
      return actual.writeFileSync(...arguments_);
    },
  };
});

function temporaryRoot(): string {
  return fs.mkdtempSync(join(tmpdir(), "sytui-starter-test-"));
}

function cleanup(path: string): void {
  fs.rmSync(path, { force: true, recursive: true });
}

function readGeneratedFiles(directory: string, files: readonly string[]): readonly string[] {
  return files.map((file) => fs.readFileSync(join(directory, file), "utf8"));
}

function onRenameOnto(destination: string, callback: () => void): void {
  hooks.rename = (target) => {
    if (target !== destination) return;
    hooks.rename = undefined;
    callback();
  };
}

function throwAtWrite(writeCount: number, failureAt: number): void {
  if (writeCount === failureAt) throw new Error("injected starter write failure");
}

describe("sytui starter", () => {
  it("writes a deterministic strict TSX app with a responsive shell", () => {
    const root = temporaryRoot();
    const first = join(root, "first");
    const second = join(root, "second");
    try {
      const firstResult = generateSytuiStarter({ directory: first, name: "demo-terminal" });
      const secondResult = generateSytuiStarter({ directory: second, name: "demo-terminal" });

      expect(firstResult.packageName).toBe("demo-terminal");
      expect(firstResult.files).toEqual([
        "package.json",
        "tsconfig.json",
        ".oxlintrc.json",
        "README.md",
        ".gitignore",
        "sytui.config.ts",
        "src/app.tsx",
        "src/theme.ts",
        "src/main.tsx",
        "src/app.test.tsx",
        "src/bun-smoke.test.tsx",
        "AGENTS.md",
        "CLAUDE.md",
        ".claude/skills/sytui/SKILL.md",
        ".claude/skills/sytui/references/components.md",
        ".claude/skills/sytui/references/from-ink.md",
        ".claude/skills/sytui/references/from-the-web.md",
        ".claude/skills/sytui/references/testing.md",
      ]);
      expect(secondResult.files).toEqual(firstResult.files);
      expect(readGeneratedFiles(first, firstResult.files)).toEqual(
        readGeneratedFiles(second, secondResult.files),
      );

      // Every configured rule exists in the plugin, and the two agree on what is an error.
      expect(readRecord(join(first, ".oxlintrc.json")).rules).toEqual(
        plugin.configs.recommended.rules,
      );

      const manifest = readRecord(join(first, "package.json"));
      expect(manifest.dependencies).toEqual({ react: "19.3.1", "@synthryn/sytui": VERSION });
      expect(JSON.stringify(manifest.devDependencies)).not.toContain('"@sytui/');
      // What `sytui dev`, `sytui test` and `npm run lint` resolve from the project.
      for (const tool of ["esbuild", "oxc-transform", "react-refresh", "oxlint"])
        expect(manifest.devDependencies).toHaveProperty(tool);
      expect(manifest.scripts).toEqual({
        dev: "sytui dev src/main.tsx --watch sytui.config.ts",
        build: "tsc -p tsconfig.json",
        start: "npm run build && node dist/main.js",
        test: "npm run build && node --test dist/app.test.js",
        "start:bun": "npm run build && bun dist/main.js",
        "test:bun": "npm run build && bun test dist/bun-smoke.test.js",
        lint: "oxlint src",
        check: "npm run lint && npm test",
      });
      expect(manifest.engines).toEqual({
        node: ">=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27",
        bun: ">=1.3 <2",
      });
      const tsconfig = readRecord(join(first, "tsconfig.json"));
      expect(tsconfig.compilerOptions).toMatchObject({
        strict: true,
        jsx: "react-jsx",
        jsxImportSource: "@synthryn/sytui",
      });
      const require = createRequire(import.meta.url);
      const typescriptDirectory = dirname(require.resolve("typescript/package.json"));
      const generatedNodeModules = join(first, "node_modules");
      expect(fs.existsSync(generatedNodeModules)).toBe(false);
      fs.symlinkSync(
        join(import.meta.dirname, "../node_modules"),
        generatedNodeModules,
        "junction",
      );
      const compiler = spawnSync(
        process.execPath,
        [join(typescriptDirectory, "bin/tsc"), "-p", join(first, "tsconfig.json"), "--noCheck"],
        { encoding: "utf8" },
      );
      expect(compiler.error).toBeUndefined();
      expect(compiler.status, compiler.stdout + compiler.stderr).toBe(0);
      const emittedApp = fs.readFileSync(join(first, "dist/app.js"), "utf8");
      const emittedMain = fs.readFileSync(join(first, "dist/main.js"), "utf8");
      const appImports = importedPackages(emittedApp);
      const mainImports = importedPackages(emittedMain);
      expect(appImports).toEqual(["@synthryn/sytui/jsx-runtime", "react", "@synthryn/sytui"]);
      expect(mainImports).toEqual([
        "@synthryn/sytui/jsx-runtime",
        "@synthryn/sytui",
        "./app.js",
        "./theme.js",
      ]);
    } finally {
      cleanup(root);
    }
  });

  it("writes a tested example as the app of a template", () => {
    const root = temporaryRoot();
    try {
      for (const template of ["chat", "logs", "settings"] as const) {
        const directory = join(root, template);
        const { files } = generateSytuiStarter({ directory, template });
        expect(files).toContain("src/app.test.tsx");
        expect(files).not.toContain("src/bun-smoke.test.tsx");
        expect(files.includes("src/lines.ts")).toBe(template === "logs");
        const example = join(import.meta.dirname, "../../../examples", template);
        expect(fs.readFileSync(join(directory, "src/app.tsx"), "utf8")).toBe(
          fs.readFileSync(join(example, "app.tsx"), "utf8"),
        );
        const main = fs.readFileSync(join(directory, "src/main.tsx"), "utf8");
        expect(main).toMatch(/from "\.\/app\.js";/u);
        expect(main).not.toContain("examples/");
        expect(readRecord(join(directory, "package.json")).scripts).not.toHaveProperty("test:bun");
      }
      expect(
        () =>
          void Reflect.apply(generateSytuiStarter, undefined, [
            { directory: join(root, "other"), template: "todo" },
          ]),
      ).toThrowError(expect.objectContaining({ code: "starter-unknown-template" }));
      expect(fs.existsSync(join(root, "other"))).toBe(false);
    } finally {
      cleanup(root);
    }
  });

  it("names only package files that exist in the instructions for agents", () => {
    const root = temporaryRoot();
    try {
      const directory = join(root, "app");
      generateSytuiStarter({ directory });
      const notes = fs.readFileSync(join(directory, "AGENTS.md"), "utf8");
      const repository = join(import.meta.dirname, "../../..");
      const pages = [...notes.matchAll(/^- `([a-z/-]+\.md)`/gmu)].flatMap((match) =>
        match.slice(1),
      );
      expect(pages.length).toBeGreaterThan(0);
      for (const page of pages)
        expect(fs.existsSync(join(repository, "docs", page)), page).toBe(true);
    } finally {
      cleanup(root);
    }
  });

  it("fills a fresh repository, names the package after the folder and allows ..", () => {
    const root = temporaryRoot();
    try {
      const repository = join(root, "My_App");
      fs.mkdirSync(join(repository, ".git"), { recursive: true });
      fs.writeFileSync(join(repository, ".git/HEAD"), "ref: refs/heads/main\n");
      const result = generateSytuiStarter({ directory: `${repository}/../My_App` });
      expect(result.packageName).toBe("my-app");
      expect(fs.readFileSync(join(repository, ".git/HEAD"), "utf8")).toContain("main");
      expect(fs.existsSync(join(repository, "src/app.tsx"))).toBe(true);
    } finally {
      cleanup(root);
    }
  });

  it("fills a repository whose parent cannot be written", () => {
    const root = temporaryRoot();
    const repository = join(root, "mounted");
    fs.mkdirSync(join(repository, ".git"), { recursive: true });
    fs.chmodSync(root, 0o500);
    try {
      const result = generateSytuiStarter({ directory: repository });
      expect(fs.readdirSync(repository).toSorted()).toEqual(
        [
          ...new Set([".git", ...result.files.map((file) => file.replace(/\/.*$/u, ""))]),
        ].toSorted(),
      );
    } finally {
      fs.chmodSync(root, 0o700);
      cleanup(root);
    }
  });

  it("leaves a repository as it was when a file cannot be moved in", () => {
    const root = temporaryRoot();
    const repository = join(root, "interrupted");
    fs.mkdirSync(join(repository, ".git"), { recursive: true });
    let renames = 0;
    hooks.rename = () => {
      renames += 1;
      throwAtWrite(renames, 3);
    };
    try {
      expect(() => generateSytuiStarter({ directory: repository })).toThrowError(
        expect.objectContaining({ code: "starter-write-failed" }),
      );
      expect(fs.readdirSync(repository)).toEqual([".git"]);
    } finally {
      hooks.rename = undefined;
      cleanup(root);
    }
  });

  it("rejects traversal, invalid names, and non-empty destinations", () => {
    const root = temporaryRoot();
    try {
      const cases: readonly [SytuiStarterOptions, string][] = [
        [{ directory: join(root, "name-escape"), name: "../escape" }, "starter-path-traversal"],
        [{ directory: join(root, "123") }, "starter-invalid-name"],
      ];
      for (const [options, code] of cases) {
        expect(() => generateSytuiStarter(options)).toThrowError(expect.objectContaining({ code }));
      }

      const occupied = join(root, "occupied");
      const occupiedFile = join(occupied, "keep.txt");
      generateSytuiStarter({ directory: occupied, name: "occupied" });
      fs.writeFileSync(occupiedFile, "keep\n");
      expect(() => generateSytuiStarter({ directory: occupied, name: "occupied" })).toThrowError(
        expect.objectContaining({ code: "starter-directory-not-empty" }),
      );
      expect(fs.readFileSync(occupiedFile, "utf8")).toBe("keep\n");

      const fileDestination = join(root, "destination-file");
      fs.writeFileSync(fileDestination, "keep-file\n");
      expect(() => generateSytuiStarter({ directory: fileDestination })).toThrowError(
        expect.objectContaining({ code: "starter-invalid-directory" }),
      );
      expect(fs.readFileSync(fileDestination, "utf8")).toBe("keep-file\n");
    } finally {
      cleanup(root);
    }
  });

  it("does not overwrite an entry created after the empty-directory check", () => {
    const root = temporaryRoot();
    const destination = join(root, "raced");
    fs.mkdirSync(destination);
    let finalRenameObserved = false;
    onRenameOnto(destination, () => {
      finalRenameObserved = true;
      fs.writeFileSync(join(destination, "created-after-check.txt"), "preserve\n");
    });

    try {
      expect(() => generateSytuiStarter({ directory: destination, name: "raced" })).toThrowError(
        expect.objectContaining({ code: "starter-directory-not-empty" }),
      );
      expect(finalRenameObserved).toBe(true);
      expect(fs.readFileSync(join(destination, "created-after-check.txt"), "utf8")).toBe(
        "preserve\n",
      );
      expect(fs.readdirSync(destination)).toEqual(["created-after-check.txt"]);
    } finally {
      hooks.rename = undefined;
      cleanup(root);
    }
  });

  it("fails closed when a file replaces the destination before publication", () => {
    const root = temporaryRoot();
    const destination = join(root, "raced-file");
    fs.mkdirSync(destination);
    onRenameOnto(destination, () => {
      fs.rmdirSync(destination);
      fs.writeFileSync(destination, "preserve\n");
    });

    try {
      expect(() =>
        generateSytuiStarter({ directory: destination, name: "raced-file" }),
      ).toThrowError(expect.objectContaining({ code: "starter-invalid-directory" }));
      expect(fs.readFileSync(destination, "utf8")).toBe("preserve\n");
    } finally {
      hooks.rename = undefined;
      cleanup(root);
    }
  });

  it("publishes through an empty-directory replacement fallback", () => {
    const root = temporaryRoot();
    const destination = join(root, "fallback");
    fs.mkdirSync(destination);
    onRenameOnto(destination, () => {
      throw Object.assign(new Error("destination replacement unsupported"), { code: "EEXIST" });
    });

    try {
      const result = generateSytuiStarter({ directory: destination, name: "fallback" });
      expect(result.files).toContain("package.json");
      for (const file of result.files)
        expect(fs.existsSync(join(destination, file)), file).toBe(true);
    } finally {
      hooks.rename = undefined;
      cleanup(root);
    }
  });

  it("rolls back every staged file when a write fails", () => {
    const root = temporaryRoot();
    const destination = join(root, "write-failure");
    let writes = 0;
    hooks.write = () => {
      writes += 1;
      throwAtWrite(writes, 2);
    };

    try {
      expect(() => generateSytuiStarter({ directory: destination, name: "write-failure" })).toThrow(
        expect.objectContaining({ code: "starter-write-failed" }),
      );
      expect(writes).toBe(2);
      expect(fs.existsSync(destination)).toBe(false);
      expect(fs.readdirSync(root)).toEqual([]);
    } finally {
      hooks.write = undefined;
      cleanup(root);
    }
  });
});

function readRecord(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(fs.readFileSync(path, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`expected a JSON object in ${path}`);
  }
  return Object.fromEntries(Object.entries(value));
}

function importedPackages(source: string): readonly string[] {
  return [...source.matchAll(/(?:from|import)\s+["']([^"']+)["']/gu)].map(
    (match) => match[1] ?? "",
  );
}
