import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { buildStyleBundle } from "./build-style-bundle.mjs";

const contract = JSON.parse(
  readFileSync(new URL("../spec/sytui/style-source-scan.json", import.meta.url), "utf8"),
);
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export function selectedScan(base = {}) {
  return {
    format: "sytui.style-scan",
    version: 3,
    contractRevision: contract.revision,
    contractDigest: contract.manifestDigest,
    selection: {
      profile: "sdk-style-v1",
      catalogRevision: "0.11",
      registryRevision: "0.3",
      catalogDigest: "0102030405060708",
      themeIdentity: { lineage: "0000000000000000", contentRevision: "0000000000000000" },
      themeGeneration: 0,
      extensionDigest: "0000000000000000",
      limits: { ...contract.profiles["sdk-style-v1"].limits },
    },
    implementationIdentity: "1112131415161718",
    inputIdentity: "2122232425262728",
    dependencyIdentity: "3132333435363738",
    files: [],
    rejectedFiles: [],
    candidates: 0,
    diagnostics: 0,
    candidateRecords: [],
    dynamicSlots: [],
    constructedRecords: [],
    diagnosticRecords: [],
    coverage: { complete: true, files: 0, sourceBytes: 0 },
    work: { admissionAttempts: 0, admissionBytes: 0, rejected: 0, ordinaryRejections: [] },
    ...base,
  };
}

function fixture(snapshot) {
  const root = mkdtempSync(join(tmpdir(), "sytui-selected-contract-"));
  const bytes = Buffer.from("injected artifact");
  const metadata = {
    format: "sytui.style-bundle",
    revision: "0.3",
    bytes: bytes.length,
    inputIdentity: "4142434445464748",
  };
  const calls = [];
  const options = {
    root,
    config: { sourceProfile: "sdk-style-v1", sourceGlobs: ["src/**"] },
    output: join(root, "bundle.bin"),
    metadata: join(root, "bundle.json"),
    manifest: join(root, "manifest.json"),
    sourceMap: join(root, "map.json"),
    cacheDirectory: join(root, "cache"),
    scan: (inputs) => {
      calls.push(inputs);
      return structuredClone(snapshot);
    },
    run: (inputs) => {
      calls.push(inputs);
      writeFileSync(inputs.scanManifest, JSON.stringify(snapshot));
      writeFileSync(inputs.output, bytes);
    },
    validate: () => metadata,
  };
  return { root, calls, options, close: () => rmSync(root, { recursive: true, force: true }) };
}

export function registerStyleSourceScanContractTests() {
  registerTraceTests();
  registerSchemaTests();
  registerIdentityTests();
  registerDiagnosticTests();
}

function registerSchemaTests() {
  void test("style source scan contract: canonical seed hash and public-only fields", () => {
    const { manifestDigest, ...payload } = contract;
    assert.equal(createHash("sha256").update(canonical(payload)).digest("hex"), manifestDigest);
    assert.equal(contract.revision, "0.3");
    assert.equal(contract.binaryBundleRevision, "0.3");
    assert.equal(contract.ordinaryRejectionMaxCategories, 20);
    const model = readFileSync(
      new URL("../crates/sytui-engine/src/style_source_scanner/model.rs", import.meta.url),
      "utf8",
    );
    const categoryTable = model.split("static ORDINARY_REJECTION_CATEGORIES:")[1].split("];", 1)[0];
    const rustCategories = [
      ...categoryTable.matchAll(/\("(tokenizer|value)", "([A-Za-z_]+)"\)/gu),
    ].map((match) => [match[1], match[2]]);
    const wireCategories = Object.entries(contract.ordinaryRejectionCodes)
      .flatMap(([stage, codes]) => codes.map((code) => [stage, code]))
      .toSorted((left, right) => (left.join("\0") < right.join("\0") ? -1 : 1));
    assert.deepEqual(rustCategories, wireCategories);
    assert.equal(Object.hasOwn(contract, "history"), false);
    assert.equal(Object.hasOwn(contract, "proposalGeneration"), false);
    const source = readFileSync(
      new URL("../crates/sytui-engine/src/bin/style-bundle.rs", import.meta.url),
      "utf8",
    );
    assert.equal(
      source.match(/const SELECTED_CONTRACT_DIGEST: &str =\s*"([a-f0-9]{64})";/u)?.[1],
      manifestDigest,
    );
    const library = readFileSync(
      new URL("../crates/sytui-engine/src/style_source_scanner.rs", import.meta.url),
      "utf8",
    );
    assert.equal(
      library.match(/SELECTED_CONTRACT_REVISION: &str = "([0-9.]+)";/u)?.[1],
      contract.revision,
    );
    assert.equal(
      library.match(/SELECTED_CONTRACT_DIGEST: &str =\s*"([a-f0-9]{64})";/u)?.[1],
      manifestDigest,
    );
  });
  void test("style source scan contract: duplicate wire keys fail before publication", () => {
    const snapshot = selectedScan();
    const environment = fixture(snapshot);
    const run = environment.options.run;
    environment.options.run = (inputs) => {
      run(inputs);
      writeFileSync(
        inputs.scanManifest,
        JSON.stringify(snapshot).replace('"version":3', '"version":3,"version":3'),
      );
    };
    try {
      writeFileSync(environment.options.output, "old success");
      assert.throws(
        () => buildStyleBundle(environment.options),
        /style scan manifest is not valid JSON/u,
      );
      assert.equal(readFileSync(environment.options.output, "utf8"), "old success");
      assert.equal(existsSync(environment.options.cacheDirectory), false);
    } finally {
      environment.close();
    }
  });
  void test("style source scan contract: malformed, incomplete and wrong-mode results never publish", () => {
    const mutations = [
      (value) => {
        value.contractDigest = "0".repeat(64);
      },
      (value) => {
        value.selection.limits.admissionAttempts += 1;
      },
      (value) => {
        value.selection.extra = true;
      },
      (value) => {
        value.extra = true;
      },
      (value) => {
        value.coverage.complete = false;
      },
      (value) => {
        value.version = 1;
      },
      (value) => {
        value.work.admissionAttempts = 1;
      },
      (value) => {
        value.files = [{ path: "../escape.ts", bytes: 0, digest: "0102030405060708" }];
      },
      (value) => {
        value.files = [{ path: "bad.ts", bytes: 3, digest: "0102030405060708" }];
        value.coverage.files = 1;
        value.coverage.sourceBytes = 3;
        value.candidates = 1;
        value.candidateRecords = [{ file: "bad.ts", kind: "string", source: "p-1", span: [1, 4] }];
      },
      (value) => {
        value.rejectedFiles = [
          { path: "bad.ts", observedBytes: "3", readBytes: 3, reason: "invalid-utf8" },
        ];
        value.coverage.complete = false;
        value.diagnostics = 1;
        value.diagnosticRecords = [
          {
            kind: "invalid-utf8",
            message: "source file is not valid UTF-8",
            file: "bad.ts",
            span: [1, 2],
            impact: "incomplete",
          },
        ];
      },
      (value) => {
        value.rejectedFiles = [
          { path: "huge.ts", observedBytes: "1048577", readBytes: 0, reason: "file-too-large" },
        ];
        value.coverage.complete = false;
        value.diagnostics = 1;
        value.diagnosticRecords = [
          {
            kind: "file-too-large",
            message: "source file exceeds its byte limit",
            file: "huge.ts",
            impact: "incomplete",
          },
        ];
      },
    ];
    for (const mutate of mutations) {
      const snapshot = selectedScan();
      mutate(snapshot);
      const environment = fixture(snapshot);
      try {
        writeFileSync(environment.options.output, "old success");
        assert.throws(
          () => buildStyleBundle(environment.options),
          /selected style scan|selected diagnostic|selected rejected/u,
        );
        assert.equal(readFileSync(environment.options.output, "utf8"), "old success");
        assert.equal(existsSync(environment.options.cacheDirectory), false);
        assert.equal(environment.calls.length, 1);
      } finally {
        environment.close();
      }
    }
    const environment = fixture(selectedScan());
    try {
      assert.throws(
        () => buildStyleBundle({ ...environment.options, config: {} }),
        /style scan manifest is malformed/u,
      );
    } finally {
      environment.close();
    }
  });
}

function registerIdentityTests() {
  void test("style source scan contract: revision-only old caches cannot be reused", () => {
    const environment = fixture(selectedScan());
    try {
      const first = buildStyleBundle(environment.options);
      const metadataPath = join(
        environment.options.cacheDirectory,
        `style-bundle-${first.inputDigest}.json`,
      );
      const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
      metadata.snapshot.contractRevision = "0.1";
      writeFileSync(metadataPath, JSON.stringify(metadata));
      assert.equal(buildStyleBundle(environment.options).rebuilt, true);
      assert.equal(
        JSON.parse(readFileSync(environment.options.manifest, "utf8")).contractRevision,
        "0.3",
      );
    } finally {
      environment.close();
    }
  });
  void test("style source scan contract: a self-consistent old seed cannot downgrade the consumer", async () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-selected-old-seed-"));
    try {
      mkdirSync(join(root, "scripts"));
      mkdirSync(join(root, "spec", "sytui"), { recursive: true });
      const helper = join(root, "scripts", "style-source-scan.mjs");
      writeFileSync(helper, readFileSync(new URL("./style-source-scan.mjs", import.meta.url)));
      const { manifestDigest: omitted, ...old } = contract;
      assert.equal(typeof omitted, "string");
      old.revision = "0.1";
      old.manifestDigest = createHash("sha256").update(canonical(old)).digest("hex");
      writeFileSync(join(root, "spec", "sytui", "style-source-scan.json"), JSON.stringify(old));
      await assert.rejects(
        import(pathToFileURL(helper).href),
        /contract digest or revision is incompatible/u,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  void test("style source scan contract: selected snapshots bind cache and generated identities", () => {
    const snapshot = selectedScan();
    const environment = fixture(snapshot);
    try {
      const first = buildStyleBundle(environment.options);
      assert.equal(buildStyleBundle(environment.options).rebuilt, false);
      assert.ok(environment.calls.every((call) => call.sourceProfile === "sdk-style-v1"));
      for (const path of [environment.options.manifest, environment.options.sourceMap]) {
        const generated = JSON.parse(readFileSync(path, "utf8"));
        assert.equal(generated.version, 3);
        for (const key of [
          "contractRevision",
          "contractDigest",
          "selection",
          "implementationIdentity",
          "coverage",
          "work",
          "rejectedFiles",
        ])
          assert.deepEqual(generated[key], snapshot[key]);
      }
      snapshot.implementationIdentity = "5152535455565758";
      const changed = buildStyleBundle(environment.options);
      assert.equal(changed.rebuilt, true);
      assert.notEqual(changed.inputDigest, first.inputDigest);
      snapshot.files = [{ path: "src/non-style.ts", bytes: 7, digest: "6162636465666768" }];
      snapshot.coverage = { complete: true, files: 1, sourceBytes: 7 };
      const withEmptySource = buildStyleBundle(environment.options);
      snapshot.files[0].digest = "7172737475767778";
      assert.notEqual(
        buildStyleBundle(environment.options).inputDigest,
        withEmptySource.inputDigest,
      );
    } finally {
      environment.close();
    }
  });
  void test("style source scan contract: mode-only changes invalidate identical source snapshots", () => {
    const environment = fixture(selectedScan());
    const snapshot = (profile) =>
      profile === "sdk-style-v1"
        ? selectedScan()
        : {
            format: "sytui.style-scan",
            version: 1,
            inputIdentity: "2122232425262728",
            dependencyIdentity: "3132333435363738",
            files: [],
            candidates: 0,
            diagnostics: 0,
          };
    environment.options.scan = (inputs) => snapshot(inputs.sourceProfile);
    const run = environment.options.run;
    environment.options.run = (inputs) => {
      run(inputs);
      writeFileSync(inputs.scanManifest, JSON.stringify(snapshot(inputs.sourceProfile)));
    };
    try {
      const selected = buildStyleBundle(environment.options);
      const generic = buildStyleBundle({ ...environment.options, sourceProfile: "lexical-v1" });
      assert.notEqual(selected.inputDigest, generic.inputDigest);
      assert.equal(generic.rebuilt, true);
      assert.equal(JSON.parse(readFileSync(environment.options.manifest, "utf8")).version, 1);
      for (const sourceProfile of [null, false, "unknown"])
        assert.throws(
          () => buildStyleBundle({ ...environment.options, sourceProfile }),
          /unknown style source profile/u,
        );
    } finally {
      environment.close();
    }
  });
}

function registerDiagnosticTests() {
  void test("style source scan contract: rejected-byte diagnostics are not candidate provenance", () => {
    for (const rejected of [
      { path: "bad.ts", observedBytes: "3", readBytes: 3, reason: "invalid-utf8" },
      { path: "huge.ts", observedBytes: "1048577", readBytes: 0, reason: "file-too-large" },
    ]) {
      const record = {
        kind: rejected.reason,
        message:
          rejected.reason === "invalid-utf8"
            ? "source file is not valid UTF-8"
            : "source file exceeds its byte limit",
        file: rejected.path,
        impact: "incomplete",
        ...(rejected.readBytes === 0 ? {} : { span: [1, 2] }),
      };
      const snapshot = selectedScan({
        rejectedFiles: [rejected],
        diagnostics: 1,
        diagnosticRecords: [record],
        coverage: { complete: false, files: 0, sourceBytes: 0 },
      });
      const environment = fixture(snapshot);
      try {
        assert.throws(() => buildStyleBundle(environment.options), {
          message: "selected style scan is incomplete",
        });
        record.span = [0, rejected.readBytes + 1];
        assert.throws(() => buildStyleBundle(environment.options), /selected diagnostic span/u);
      } finally {
        environment.close();
      }
    }
  });
  void test("style source scan contract: ordinary outcomes are exact bounded histogram rows", () => {
    const snapshot = selectedScan({
      work: {
        admissionAttempts: 3,
        admissionBytes: 300,
        rejected: 3,
        ordinaryRejections: [
          { stage: "tokenizer", code: "ControlCharacter", count: 2, overlongCount: 2 },
          { stage: "value", code: "SYTUI_STYLE_UNKNOWN_UTILITY", count: 1, overlongCount: 0 },
        ],
      },
    });
    const environment = fixture(snapshot);
    try {
      const first = buildStyleBundle(environment.options);
      const generated = JSON.parse(readFileSync(environment.options.manifest, "utf8"));
      assert.deepEqual(generated.work, snapshot.work);
      assert.deepEqual(generated.diagnostics, []);
      assert.equal(buildStyleBundle(environment.options).rebuilt, false);
      snapshot.work.ordinaryRejections[0].overlongCount = 1;
      const changed = buildStyleBundle(environment.options);
      assert.equal(changed.rebuilt, true);
      assert.notEqual(changed.inputDigest, first.inputDigest);
    } finally {
      environment.close();
    }
  });
  registerHistogramFailures();
}

function registerHistogramFailures() {
  void test("style source scan contract: all twenty closed ordinary categories are representable", () => {
    const rows = Object.entries(contract.ordinaryRejectionCodes)
      .flatMap(([stage, codes]) =>
        codes.map((code) => ({ stage, code, count: 1, overlongCount: 0 })),
      )
      .toSorted((left, right) =>
        `${left.stage}\0${left.code}` < `${right.stage}\0${right.code}` ? -1 : 1,
      );
    const environment = fixture(
      selectedScan({
        work: { admissionAttempts: 20, admissionBytes: 20, rejected: 20, ordinaryRejections: rows },
      }),
    );
    try {
      buildStyleBundle(environment.options);
      assert.equal(rows.length, 20);
    } finally {
      environment.close();
    }
  });
  void test("style source scan contract: malformed ordinary histograms fail closed", () => {
    const row = { stage: "tokenizer", code: "ControlCharacter", count: 1, overlongCount: 1 };
    const invalid = [
      undefined,
      null,
      {},
      [row, row],
      [{ ...row, count: 0 }],
      [{ ...row, count: -1 }],
      [{ ...row, count: Number.MAX_SAFE_INTEGER + 1 }],
      [{ ...row, overlongCount: -1 }],
      [{ ...row, overlongCount: 2 }],
      [{ ...row, overlongCount: Number.MAX_SAFE_INTEGER + 1 }],
      [{ ...row, code: "TokenTooLong" }],
      [{ ...row, code: "TooManyTokens" }],
      [{ ...row, stage: "program" }],
      [{ ...row, stage: "value", code: "SYTUI_STYLE_LIMIT_EXCEEDED" }],
      [{ ...row, extra: 1 }],
      [{ stage: row.stage, code: row.code, count: 1 }],
      Array.from({ length: 21 }, () => ({ ...row })),
      [{ stage: "value", code: "SYTUI_STYLE_UNKNOWN_UTILITY", count: 1, overlongCount: 0 }, row],
      [{ ...row, count: 2 }],
      [],
    ];
    for (const rows of invalid) {
      const snapshot = selectedScan({
        work: { admissionAttempts: 1, admissionBytes: 150, rejected: 1, ordinaryRejections: rows },
      });
      const environment = fixture(snapshot);
      try {
        writeFileSync(environment.options.output, "old success");
        assert.throws(
          () => buildStyleBundle(environment.options),
          /selected ordinary rejection|selected style scan/u,
        );
        assert.equal(readFileSync(environment.options.output, "utf8"), "old success");
        assert.equal(existsSync(environment.options.cacheDirectory), false);
      } finally {
        environment.close();
      }
    }
  });
  void test("style source scan contract: old selected revisions and proof diagnostics are incompatible", () => {
    for (const mutate of [
      (snapshot) => {
        snapshot.contractRevision = "0.1";
      },
      (snapshot) => {
        snapshot.contractDigest =
          "7ed482dd93e4026b4a7c90a5eaeb8ec21e0a6f783dae0e1f09a501a5ce760219";
      },
      (snapshot) => {
        snapshot.work = { admissionAttempts: 0, admissionBytes: 0, rejected: 0 };
      },
      (snapshot) => {
        snapshot.diagnostics = 1;
        snapshot.diagnosticRecords = [
          {
            kind: "token-too-long",
            message: "source candidate exceeds its byte limit",
            impact: "informational",
          },
        ];
      },
      (snapshot) => {
        snapshot.diagnostics = 1;
        snapshot.diagnosticRecords = [
          {
            kind: "token-too-long",
            message: "source candidate exceeds its byte limit",
            impact: "informational",
            proof: {
              kind: "canonical-non-style",
              stage: "tokenizer",
              code: "ControlCharacter",
              span: [0, 0],
            },
          },
        ];
      },
    ]) {
      const snapshot = selectedScan();
      mutate(snapshot);
      const environment = fixture(snapshot);
      try {
        assert.throws(
          () => buildStyleBundle(environment.options),
          /selected style scan|selected diagnostic/u,
        );
      } finally {
        environment.close();
      }
    }
  });
}

function registerTraceTests() {
  const traceSnapshot = () =>
    selectedScan({
      files: [{ path: "src/a.ts", bytes: 8, digest: "0102030405060708" }],
      coverage: { complete: true, files: 1, sourceBytes: 8 },
      constructedRecords: [
        { file: "src/a.ts", span: [0, 2] },
        { file: "src/a.ts", span: [0, 2] },
      ],
    });
  void test("style source scan contract: trace multiplicity binds both reports and cache", () => {
    const snapshot = traceSnapshot();
    const environment = fixture(snapshot);
    try {
      const first = buildStyleBundle(environment.options);
      for (const path of [environment.options.manifest, environment.options.sourceMap]) {
        const generated = JSON.parse(readFileSync(path, "utf8"));
        assert.equal(generated.version, 3);
        assert.deepEqual(generated.sources, ["src/a.ts"]);
        assert.deepEqual(generated.constructedRecords, [
          [0, 0, 2],
          [0, 0, 2],
        ]);
      }
      assert.equal(buildStyleBundle(environment.options).rebuilt, false);
      const cachePath = join(
        environment.options.cacheDirectory,
        `style-bundle-${first.inputDigest}.json`,
      );
      const cache = JSON.parse(readFileSync(cachePath, "utf8"));
      cache.snapshot.constructedRecords.pop();
      writeFileSync(cachePath, JSON.stringify(cache));
      assert.equal(buildStyleBundle(environment.options).rebuilt, true);
      snapshot.constructedRecords.pop();
      assert.notEqual(buildStyleBundle(environment.options).inputDigest, first.inputDigest);
    } finally {
      environment.close();
    }
  });
  void test("style source scan contract: trace rejects malformed stale mixed and operational records", () => {
    const mutations = [
      (value) => {
        delete value.constructedRecords;
      },
      (value) => {
        value.version = 2;
      },
      (value) => {
        value.contractRevision = "0.2";
      },
      (value) => {
        value.constructedRecords[0].kind = "constructed-fragment";
      },
      (value) => {
        value.constructedRecords[0].file = "../a.ts";
      },
      (value) => {
        value.constructedRecords[0].file = "<safelist>";
      },
      (value) => {
        value.constructedRecords[0].span = [0, 9];
      },
      (value) => {
        value.constructedRecords[0].span = [0, Number.MAX_SAFE_INTEGER + 1];
      },
      (value) => {
        value.constructedRecords[0].span = [2, 3];
      },
      (value) => {
        value.diagnostics = 1;
        value.diagnosticRecords = [
          {
            kind: "constructed-fragment",
            impact: "informational",
            message: contract.constructedRecordSemantics.message,
            file: "src/a.ts",
            span: [0, 2],
          },
        ];
      },
    ];
    for (const mutate of mutations) {
      const snapshot = traceSnapshot();
      mutate(snapshot);
      const environment = fixture(snapshot);
      try {
        assert.throws(() => buildStyleBundle(environment.options), /selected/u);
        assert.equal(existsSync(environment.options.output), false);
      } finally {
        environment.close();
      }
    }
  });
  void test("style source scan contract: shared trace count and independent dynamic bytes stay bounded", () => {
    const snapshot = traceSnapshot();
    snapshot.constructedRecords = Array.from({ length: 16383 }, () => ({
      file: "src/a.ts",
      span: [0, 2],
    }));
    snapshot.dynamicSlots = [{ file: "src/a.ts", span: [2, 3], source: "x" }];
    const environment = fixture(snapshot);
    try {
      buildStyleBundle(environment.options);
      snapshot.constructedRecords.push({ file: "src/a.ts", span: [0, 2] });
      assert.throws(() => buildStyleBundle(environment.options), /joint trace count/u);
      snapshot.constructedRecords = [];
      snapshot.files[0].bytes = 1048576;
      snapshot.coverage.sourceBytes = 1048576;
      snapshot.dynamicSlots = Array.from({ length: 64 }, (_, index) => ({
        file: "src/a.ts",
        span: [index * 16384, (index + 1) * 16384],
        source: "x".repeat(16384),
      }));
      buildStyleBundle(environment.options);
      snapshot.dynamicSlots.push({ file: "src/a.ts", span: [0, 1], source: "x" });
      snapshot.dynamicSlots.sort(
        (left, right) => left.span[0] - right.span[0] || left.span[1] - right.span[1],
      );
      assert.throws(() => buildStyleBundle(environment.options), /dynamic source exceeds/u);
    } finally {
      environment.close();
    }
  });
}
