import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { test } from "node:test";
import { buildStyleBundle, watchStyleBundle } from "./build-style-bundle.mjs";

void test("style bundle reuses a stable Rust scan and invalidates custom globs", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const manifest = join(root, "dist", "style-bundle.manifest.json");
  const sourceMap = join(root, "dist", "style-bundle.map.json");
  const cacheDirectory = join(root, "cache");
  writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
  writeFileSync(join(root, "theme.json"), '{"surface":"canvas"}\n');
  let builds = 0;
  const scan = ({ root: scanRoot, sourceGlobs }) => fakeScan(scanRoot, sourceGlobs);
  const run = ({ output: path, scanManifest: scanPath, metadata: metadataPath, sourceGlobs }) => {
    builds += 1;
    const snapshot = fakeScan(root, sourceGlobs);
    writeJson(scanPath, snapshot);
    writeJson(metadataPath, fakeBundleMetadata());
    writeFileSync(path, validBundle());
  };
  const validate = () => fakeBundleMetadata();
  try {
    const first = buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory,
      scan,
      run,
      validate,
    });
    assert.equal(first.rebuilt, true);
    assert.equal(builds, 1);
    assert.equal(JSON.parse(readFileSync(manifest, "utf8")).format, "sytui.style-manifest");
    assert.equal(JSON.parse(readFileSync(sourceMap, "utf8")).format, "sytui.style-source-map");
    const second = buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory,
      scan,
      run,
      validate,
    });
    assert.equal(second.rebuilt, false);
    assert.equal(builds, 1);

    const third = buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory,
      sourceGlobs: ["**/*.json"],
      scan,
      run,
      validate,
    });
    assert.equal(third.rebuilt, true);
    assert.equal(builds, 2);
    assert.notEqual(first.inputDigest, third.inputDigest);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("canonical inputs ignore generated compatibility data but scan authored Markdown", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-generated-doc-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const manifest = join(root, "dist", "style-bundle.manifest.json");
  const sourceMap = join(root, "dist", "style-bundle.map.json");
  const generatedPath = "docs/site/reference/tailwind-compatibility.md";
  const authoredPath = "docs/site/reference/tailwind-compatibility-authored.md";
  mkdirSync(join(root, "docs/site/reference"), { recursive: true });
  writeFileSync(join(root, generatedPath), 'const classes = "p-generated";\n');
  writeFileSync(join(root, authoredPath), 'const classes = "p-authored";\n');
  const scanned = [];
  const scan = ({ ignoreGlobs }) => {
    const files = [generatedPath, authoredPath]
      .filter((path) => !ignoreGlobs.includes(path))
      .map((path) => {
        const bytes = readFileSync(join(root, path));
        return {
          path,
          bytes: bytes.byteLength,
          digest: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
        };
      });
    scanned.push({ ignoreGlobs, files });
    return {
      format: "sytui.style-scan",
      version: 1,
      inputIdentity: createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16),
      dependencyIdentity: "1112131415161718",
      files,
      candidates: files.length,
      diagnostics: 0,
    };
  };
  try {
    buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory: join(root, "cache"),
      scan,
      run: ({ output: path, scanManifest, metadata: metadataPath, ignoreGlobs }) => {
        writeJson(scanManifest, scan({ ignoreGlobs }));
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
    });
    assert.ok(scanned.length > 0);
    for (const snapshot of scanned) {
      assert.deepEqual(snapshot.ignoreGlobs, [generatedPath]);
      assert.deepEqual(
        snapshot.files.map((file) => file.path),
        [authoredPath],
      );
    }
    assert.deepEqual(JSON.parse(readFileSync(manifest, "utf8")).files, scanned.at(-1).files);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("serialized config forwards source, safelist, and blocklist inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-config-"));
  const configPath = join(root, "style-config.json");
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const manifest = join(root, "dist", "style-bundle.manifest.json");
  const sourceMap = join(root, "dist", "style-bundle.map.json");
  writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
  writeFileSync(
    configPath,
    JSON.stringify({
      content: { files: ["./**/*.ts"] },
      safelist: ["text-red-500", "bg-{blue,green}-500"],
      blocklist: ["p-1"],
    }),
  );
  let received;
  try {
    buildStyleBundle({
      root,
      configPath,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory: join(root, "cache"),
      scan: (options) => {
        received = options;
        return fakeScan(root, options.sourceGlobs);
      },
      run: ({ output: path, scanManifest, metadata: metadataPath, ...options }) => {
        received = options;
        writeJson(scanManifest, fakeScan(root, options.sourceGlobs));
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
    });
    assert.deepEqual(received.sourceGlobs, ["**/*.ts"]);
    assert.deepEqual(received.safelist, ["text-red-500", "bg-{blue,green}-500"]);
    assert.deepEqual(received.blocklist, ["p-1"]);
    assert.deepEqual(JSON.parse(readFileSync(manifest, "utf8")).candidates, []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects every output metadata path collision before scanning", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-output-collision-"));
  const output = join(root, "bundle.bin");
  const manifest = join(root, "bundle.manifest.json");
  const sourceMap = join(root, "bundle.map.json");
  let scans = 0;
  try {
    for (const collision of [output, manifest, sourceMap]) {
      assert.throws(
        () =>
          buildStyleBundle({
            root,
            output,
            metadata: collision,
            manifest,
            sourceMap,
            scan: () => {
              scans += 1;
              return fakeScan(root, []);
            },
          }),
        /distinct paths/u,
      );
    }
    assert.equal(scans, 0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("orders generated source identities by canonical code units", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-order-"));
  const output = join(root, "bundle.bin");
  const metadata = join(root, "bundle.json");
  const manifest = join(root, "bundle.manifest.json");
  const sourceMap = join(root, "bundle.map.json");
  const snapshot = {
    format: "sytui.style-scan",
    version: 1,
    inputIdentity: "0102030405060708",
    dependencyIdentity: "1112131415161718",
    files: [],
    candidates: 2,
    diagnostics: 0,
    candidateRecords: [
      { file: "a.ts", span: [0, 3], source: "p-1", kind: "string" },
      { file: "Z.ts", span: [0, 3], source: "p-2", kind: "string" },
    ],
    dynamicSlots: [],
    diagnosticRecords: [],
  };
  try {
    buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory: join(root, "cache"),
      scan: () => snapshot,
      run: ({ output: path, scanManifest, metadata: metadataPath }) => {
        writeJson(scanManifest, snapshot);
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
    });
    assert.deepEqual(JSON.parse(readFileSync(sourceMap, "utf8")).sources, ["Z.ts", "a.ts"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("changed scan snapshots retry instead of publishing a mixed bundle", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const cacheDirectory = join(root, "cache");
  const source = join(root, "source.ts");
  writeFileSync(source, 'const classes = "p-1";\n');
  let scans = 0;
  let builds = 0;
  const scan = ({ root: scanRoot, sourceGlobs }) => {
    scans += 1;
    if (scans === 2) writeFileSync(source, 'const classes = "p-2";\n');
    return fakeScan(scanRoot, sourceGlobs);
  };
  const run = ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
    builds += 1;
    writeJson(scanManifest, fakeScan(root, sourceGlobs));
    writeJson(metadataPath, fakeBundleMetadata());
    writeFileSync(path, validBundle());
  };
  try {
    const result = buildStyleBundle({
      root,
      output,
      metadata,
      cacheDirectory,
      scan,
      run,
      validate: () => fakeBundleMetadata(),
    });
    assert.equal(result.rebuilt, true);
    assert.equal(builds, 2);
    assert.equal(scans, 3);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("tampered and oversized artifacts fail closed", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const cacheDirectory = join(root, "cache");
  writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
  let builds = 0;
  const scan = ({ root: scanRoot, sourceGlobs }) => fakeScan(scanRoot, sourceGlobs);
  const run = ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
    builds += 1;
    writeJson(scanManifest, fakeScan(root, sourceGlobs));
    writeJson(metadataPath, fakeBundleMetadata());
    writeFileSync(path, validBundle());
  };
  try {
    const first = buildStyleBundle({
      root,
      output,
      metadata,
      cacheDirectory,
      scan,
      run,
      validate: () => fakeBundleMetadata(),
    });
    writeFileSync(
      join(cacheDirectory, `style-bundle-${first.inputDigest}.bin`),
      Buffer.from("bad"),
    );
    const second = buildStyleBundle({
      root,
      output,
      metadata,
      cacheDirectory,
      scan,
      run,
      validate: () => fakeBundleMetadata(),
    });
    assert.equal(second.rebuilt, true);
    assert.equal(builds, 2);

    assert.throws(
      () =>
        buildStyleBundle({
          root,
          output,
          metadata,
          cacheDirectory: join(root, "large-cache"),
          scan,
          run: ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
            writeJson(scanManifest, fakeScan(root, sourceGlobs));
            writeJson(metadataPath, fakeBundleMetadata());
            writeFileSync(path, Buffer.alloc(8 * 1024 * 1024 + 1));
          },
          validate: () => fakeBundleMetadata(),
        }),
      /exceeds 8388608 bytes/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("watch registration is bounded and closes cleanly", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-watch-"));
  let builds = 0;
  const registrations = new Map();
  try {
    writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
    const watcher = watchStyleBundle({
      root,
      scan: ({ root: scanRoot, sourceGlobs }) => fakeScan(scanRoot, sourceGlobs),
      run: ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
        builds += 1;
        writeJson(scanManifest, fakeScan(root, sourceGlobs));
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
      watchFactory: (directory, _options, listener) => {
        registrations.set(directory, listener);
        return { close: () => undefined };
      },
    });
    assert.ok(watcher.directoryCount <= 1_024);
    assert.equal(builds, 1);
    mkdirSync(join(root, "new-directory"));
    registrations.get(root)("rename", "new-directory");
    assert.ok(registrations.has(join(root, "new-directory")));
    watcher.close();
    watcher.close();
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("watch mode fails closed when directory coverage is incomplete", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-watch-limit-"));
  try {
    for (let index = 0; index <= 1_024; index += 1) {
      mkdirSync(join(root, `directory-${index}`));
    }
    assert.throws(
      () =>
        watchStyleBundle({
          root,
          run: () => undefined,
          validate: () => fakeBundleMetadata(),
          watchFactory: () => ({ close: () => undefined }),
        }),
      /coverage incomplete: watch directory limit exceeded/u,
    );
    const fileRoot = join(root, "not-a-directory");
    writeFileSync(fileRoot, "source");
    assert.throws(
      () =>
        watchStyleBundle({
          root: fileRoot,
          run: () => undefined,
          validate: () => fakeBundleMetadata(),
          watchFactory: () => ({ close: () => undefined }),
        }),
      /coverage incomplete: could not read watch directory/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

function fakeScan(root, sourceGlobs) {
  const files = readdirSync(root, { withFileTypes: true })
    .filter((entry) => {
      if (!entry.isFile()) return false;
      const extension = extname(entry.name);
      return sourceGlobs.length === 0
        ? extension === ".ts"
        : sourceGlobs.some((glob) => glob.endsWith(extension));
    })
    .toSorted((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    .map((entry) => {
      const bytes = readFileSync(join(root, entry.name));
      return {
        path: entry.name,
        bytes: bytes.byteLength,
        digest: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
      };
    });
  const inputIdentity = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex")
    .slice(0, 16);
  const dependencyIdentity = createHash("sha256")
    .update(JSON.stringify(sourceGlobs))
    .digest("hex")
    .slice(0, 16);
  return {
    format: "sytui.style-scan",
    version: 1,
    inputIdentity,
    dependencyIdentity,
    files,
    candidates: files.length,
    diagnostics: 0,
  };
}

function fakeBundleMetadata() {
  return {
    format: "sytui.style-bundle",
    revision: "0.2",
    bytes: 16,
    inputIdentity: "0102030405060708",
  };
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

function validBundle() {
  const bytes = Buffer.from([0x53, 0x59, 0x54, 0x42, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  let checksum = 14_695_981_039_346_656_037n;
  for (const byte of bytes.subarray(0, -8)) {
    checksum = ((checksum ^ BigInt(byte)) * 1_099_511_628_211n) & 0xffff_ffff_ffff_ffffn;
  }
  bytes.writeBigUInt64LE(checksum, bytes.length - 8);
  return bytes;
}
