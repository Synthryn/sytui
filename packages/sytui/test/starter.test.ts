import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import type { PathLike } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, vi } from "vitest";
import { generateSytuiStarter, type SytuiStarterOptions } from "../src/starter.ts";

const {
  clearRenameHook,
  clearWriteHook,
  invokeRenameHook,
  invokeWriteHook,
  setRenameHook,
  setWriteHook,
} = vi.hoisted(() => {
  let renameHook: ((target: unknown) => void) | undefined;
  let writeHook: ((target: unknown) => void) | undefined;
  return {
    clearRenameHook: () => {
      renameHook = undefined;
    },
    clearWriteHook: () => {
      writeHook = undefined;
    },
    invokeRenameHook: (target: unknown) => {
      renameHook?.(target);
    },
    invokeWriteHook: (target: unknown) => {
      writeHook?.(target);
    },
    setRenameHook: (hook: (target: unknown) => void) => {
      renameHook = hook;
    },
    setWriteHook: (hook: (target: unknown) => void) => {
      writeHook = hook;
    },
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    renameSync: (source: PathLike, target: PathLike) => {
      invokeRenameHook(target);
      return actual.renameSync(source, target);
    },
    writeFileSync: (...arguments_: Parameters<typeof actual.writeFileSync>) => {
      invokeWriteHook(arguments_[0]);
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

function invokeForTarget(target: unknown, expectedTarget: string, callback: () => void): void {
  if (typeof target !== "string" || target !== expectedTarget) return;
  callback();
}

function replacementFailure(): Error & { code: string } {
  return Object.assign(new Error("destination replacement unsupported"), { code: "EEXIST" });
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
        "README.md",
        ".gitignore",
        "src/app.tsx",
        "src/main.tsx",
        "test/app.test.mjs",
        "test/bun-smoke.test.mjs",
      ]);
      expect(secondResult.files).toEqual(firstResult.files);
      expect(readGeneratedFiles(first, firstResult.files)).toEqual(
        readGeneratedFiles(second, secondResult.files),
      );

      const manifest = readRecord(join(first, "package.json"));
      expect(manifest.dependencies).toEqual({
        "@sytui/react": "0.0.0",
        react: "19.3.0",
        sytui: "0.0.0",
      });
      expect(manifest.devDependencies).toMatchObject({ "@sytui/testing": "0.0.0" });
      expect(manifest.scripts).toEqual({
        build: "tsc -p tsconfig.json",
        start: "npm run build && node dist/main.js",
        test: "npm run build && node --test test/app.test.mjs",
        "start:bun": "npm run build && bun dist/main.js",
        "test:bun": "npm run build && bun test test/bun-smoke.test.mjs",
        check: "npm test",
      });
      expect(manifest.engines).toEqual({ node: ">=22.22.1 <23", bun: ">=1.3 <2" });
      const tsconfig = readRecord(join(first, "tsconfig.json"));
      expect(tsconfig.compilerOptions).toMatchObject({
        strict: true,
        jsx: "react-jsx",
        jsxImportSource: "@sytui/react",
      });
      const require = createRequire(import.meta.url);
      const typescriptDirectory = dirname(require.resolve("typescript/package.json"));
      const generatedNodeModules = join(first, "node_modules");
      expect(fs.existsSync(generatedNodeModules)).toBe(false);
      fs.symlinkSync(dirname(typescriptDirectory), generatedNodeModules, "junction");
      const compiler = spawnSync(
        process.execPath,
        [join(typescriptDirectory, "bin/tsc"), "-p", join(first, "tsconfig.json"), "--noCheck"],
        { encoding: "utf8", timeout: 15_000 },
      );
      expect(compiler.error).toBeUndefined();
      expect(compiler.status, compiler.stdout + compiler.stderr).toBe(0);
      const emittedApp = fs.readFileSync(join(first, "dist/app.js"), "utf8");
      const emittedMain = fs.readFileSync(join(first, "dist/main.js"), "utf8");
      const appImports = importedPackages(emittedApp);
      const mainImports = importedPackages(emittedMain);
      expect(appImports).toEqual([
        "@sytui/react/jsx-runtime",
        "react",
        "@sytui/react",
        "sytui",
        "sytui/ui",
      ]);
      expect(mainImports).toEqual(["@sytui/react/jsx-runtime", "sytui", "./app.js"]);
      // One authoring model: no native JSX runtime and no native screen factories.
      expect(appImports).not.toContain("sytui/jsx-runtime");
    } finally {
      cleanup(root);
    }
  });

  it("keeps the quickstart archive closure complete", () => {
    const quickstart = fs.readFileSync(new URL("../docs/quickstart.md", import.meta.url), "utf8");
    expect(quickstart).toContain("sytui-ui sytui-react sytui-testing sytui;");
    expect(quickstart).toContain("sytui-extension-sdk");
    expect(quickstart).toContain("sytui-extension-host");
    expect(quickstart).toContain('"$PACK_DIR"/sytui-*.tgz');
    expect(quickstart).toContain('(cd "$SYTUI_ROOT/packages/$package" && npm pack');
    expect(quickstart).not.toContain('npm --prefix "$SYTUI_ROOT/packages/$package" pack');
    expect(quickstart).toContain("sytui starter");
  });

  it("rejects traversal, invalid names, and non-empty destinations", () => {
    const root = temporaryRoot();
    try {
      const cases: readonly [SytuiStarterOptions, string][] = [
        [{ directory: `${root}/../escape` }, "starter-path-traversal"],
        [{ directory: join(root, "name-escape"), name: "../escape" }, "starter-path-traversal"],
        [{ directory: join(root, "bad name") }, "starter-invalid-name"],
      ];
      for (const [options, code] of cases) {
        expect(() => generateSytuiStarter(options)).toThrowError(expect.objectContaining({ code }));
      }

      const occupied = join(root, "occupied");
      const occupiedFile = join(occupied, "keep.txt");
      const result = generateSytuiStarter({ directory: occupied, name: "occupied" });
      expect(result.files).toHaveLength(8);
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
    setRenameHook((target) => {
      invokeForTarget(target, destination, () => {
        finalRenameObserved = true;
        clearRenameHook();
        fs.writeFileSync(join(destination, "created-after-check.txt"), "preserve\n");
      });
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
      clearRenameHook();
      cleanup(root);
    }
  });

  it("fails closed when a file replaces the destination before publication", () => {
    const root = temporaryRoot();
    const destination = join(root, "raced-file");
    fs.mkdirSync(destination);
    setRenameHook((target) => {
      invokeForTarget(target, destination, () => {
        clearRenameHook();
        fs.rmdirSync(destination);
        fs.writeFileSync(destination, "preserve\n");
      });
    });

    try {
      expect(() =>
        generateSytuiStarter({ directory: destination, name: "raced-file" }),
      ).toThrowError(expect.objectContaining({ code: "starter-invalid-directory" }));
      expect(fs.readFileSync(destination, "utf8")).toBe("preserve\n");
    } finally {
      clearRenameHook();
      cleanup(root);
    }
  });

  it("publishes through an empty-directory replacement fallback", () => {
    const root = temporaryRoot();
    const destination = join(root, "fallback");
    fs.mkdirSync(destination);
    setRenameHook((target) => {
      invokeForTarget(target, destination, () => {
        clearRenameHook();
        throw replacementFailure();
      });
    });

    try {
      const result = generateSytuiStarter({ directory: destination, name: "fallback" });
      expect(result.files).toHaveLength(8);
      expect(fs.existsSync(join(destination, "package.json"))).toBe(true);
    } finally {
      clearRenameHook();
      cleanup(root);
    }
  });

  it("rolls back every staged file when a write fails", () => {
    const root = temporaryRoot();
    const destination = join(root, "write-failure");
    let writes = 0;
    setWriteHook(() => {
      writes += 1;
      throwAtWrite(writes, 2);
    });

    try {
      expect(() => generateSytuiStarter({ directory: destination, name: "write-failure" })).toThrow(
        expect.objectContaining({ code: "starter-write-failed" }),
      );
      expect(writes).toBe(2);
      expect(fs.existsSync(destination)).toBe(false);
      expect(fs.readdirSync(root)).toEqual([]);
    } finally {
      clearWriteHook();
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
