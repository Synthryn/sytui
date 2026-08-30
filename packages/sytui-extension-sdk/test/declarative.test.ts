import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION, type ContractError } from "@sytui/spec";

import {
  computeDeclarativePackageDigest,
  DEFAULT_DECLARATIVE_PACKAGE_LIMITS,
  loadDeclarativePackage,
  parseDeclarativePackage,
  type DeclarativeManifest,
  type DeclarativePackage,
  type DeclarativePackageResources,
  type DeclarativeProvenanceRecord,
  type DeclarativeLoaderOptions,
  type LoadedDeclarativePackage,
} from "../src/index.ts";

const SEMANTIC_HASH = "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26";
const RESOURCE_PROFILE = {
  profileId: "default:0.1",
  revision: "0.1" as const,
  memoryBytes: 1,
  stackBytes: 1,
  executionMicros: 1,
  hostCallMicros: 1,
  messageBytes: 1,
  sceneNodes: 2,
  sceneDepth: 2,
  pendingTasks: 0,
  eventsPerSecond: 1,
  outputBytes: 1,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 0,
};

const RESOURCES: DeclarativePackageResources = {
  themes: [
    {
      id: "default",
      mode: "adaptive",
      tokenSetId: "base",
      recipeIds: ["surface"],
      iconSetId: "default",
      keymapId: "main",
    },
  ],
  tokenSets: [{ id: "base", values: { text: "text", surface: "surface" }, aliases: {} }],
  keymaps: [
    {
      id: "main",
      bindings: [{ keys: ["ctrl+k"], command: "open", when: null }],
    },
  ],
  recipes: [
    {
      id: "surface",
      base: { background: "surface" },
      variants: [{ name: "focused", when: "focus", values: { background: "focus" } }],
    },
  ],
  iconSets: [{ id: "default", icons: [{ id: "arrow", unicode: "→", ascii: ">" }] }],
  sceneTemplates: [
    {
      id: "shell",
      root: {
        id: "root",
        kind: "view",
        text: null,
        label: "Shell",
        value: null,
        recipeId: "surface",
        children: [
          {
            id: "title",
            kind: "text",
            text: "SyTUI",
            label: null,
            value: null,
            recipeId: null,
            children: [],
          },
        ],
      },
    },
  ],
};

function makeManifest(
  resources: DeclarativePackageResources = RESOURCES,
  overrides: Partial<DeclarativeManifest> = {},
): DeclarativeManifest {
  return {
    manifestRevision: "0.1",
    packageId: "example.declarative",
    artifactVersion: "1.0.0",
    artifactDigest: computeDeclarativePackageDigest(resources),
    contractId: "sytui.core",
    contractRevision: SYTUI_CORE_REVISION,
    semanticHash: SEMANTIC_HASH,
    extensionApi: ">=0.4 <0.5",
    contributionId: "example.theme",
    displayName: "Example theme",
    extensionClass: "declarative",
    capabilityRequests: [{ capability: "mouse", required: true, scope: "input" }],
    resourceProfile: RESOURCE_PROFILE,
    stateSchemaRevision: "0",
    platforms: ["universal"],
    licenseExpression: "MIT",
    publisher: { name: "Example", source: "https://example.test/sytui" },
    provenanceDigest: null,
    ...overrides,
  };
}

function makePackage(
  resources: DeclarativePackageResources = RESOURCES,
  source: DeclarativePackage["source"] = { kind: "bundled" },
  overrides: Partial<DeclarativeManifest> = {},
): DeclarativePackage {
  return { manifest: makeManifest(resources, overrides), source, resources };
}

function options(overrides: Partial<DeclarativeLoaderOptions> = {}): DeclarativeLoaderOptions {
  return {
    platform: "darwin",
    profile: "default:0.1",
    expectedSource: { kind: "bundled" },
    extensionApiVersion: "0.4",
    capabilities: ["mouse"],
    ...(overrides.contractRange === undefined && overrides.supportedContractRange === undefined
      ? { supportedContractRange: SYTUI_CORE_REVISION }
      : {}),
    ...overrides,
  };
}

function addUnexpectedKey<Value extends object>(value: Value, key: string, extra: unknown): Value {
  Object.defineProperty(value, key, {
    configurable: true,
    enumerable: true,
    value: extra,
    writable: true,
  });
  return value;
}

function requireLoaded(
  result: ReturnType<typeof loadDeclarativePackage>,
): LoadedDeclarativePackage {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function expectFailureAt(
  result: ReturnType<typeof loadDeclarativePackage>,
  path: string,
): ContractError {
  if (result.ok) throw new Error("expected a declarative package failure");
  expect(result.error.received).toEqual([`<invalid-at:${path}>`]);
  return result.error;
}

describe("SyTUI declarative package boundary", () => {
  it("loads immutable themes, tokens, keymaps, recipes, icons, and scenes", () => {
    const result = loadDeclarativePackage(makePackage(), options());

    const loaded = requireLoaded(result);
    expect(loaded.grantedCapabilities).toEqual(["mouse"]);
    expect(loaded.grantedCapabilityScopes).toEqual([{ capability: "mouse", scope: "input" }]);
    expect(Object.isFrozen(loaded.package)).toBe(true);
    expect(Object.isFrozen(loaded.package.resources.themes)).toBe(true);
    expect(loaded.package.resources.sceneTemplates[0]?.root.children[0]?.text).toBe("SyTUI");
  });

  it("rejects cyclic and structurally malformed boundaries", () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    const cycleResult = loadDeclarativePackage(cyclic, options());
    expect(cycleResult).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_CYCLE" } });

    const malformed = makePackage();
    const malformedResult = loadDeclarativePackage(
      {
        ...malformed,
        resources: {
          ...malformed.resources,
          themes: [{ ...malformed.resources.themes[0], extra: true }],
        },
      },
      options(),
    );
    expect(malformedResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });

    let accessorInvoked = false;
    const hostileOptions = options();
    Object.defineProperty(hostileOptions, "platform", {
      enumerable: true,
      get: () => {
        accessorInvoked = true;
        throw new Error("must not run");
      },
    });
    expect(loadDeclarativePackage(makePackage(), hostileOptions)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(accessorInvoked).toBe(false);

    let textProxyRead = false;
    const textProxy = new Proxy(
      {},
      {
        get: () => {
          textProxyRead = true;
          throw new Error("must not run");
        },
      },
    );
    expect(parseDeclarativePackage(textProxy, options())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(textProxyRead).toBe(false);
  });

  it("reports deterministic missing and unexpected manifest and resource keys", () => {
    const packageValue = makePackage();
    const manifestWithoutClass = Object.fromEntries(
      Object.entries(packageValue.manifest).filter(([key]) => key !== "extensionClass"),
    );
    expect(
      expectFailureAt(
        loadDeclarativePackage({ ...packageValue, manifest: manifestWithoutClass }, options()),
        "/manifest/extensionClass",
      ).code,
    ).toBe("SYTUI_MANIFEST_MALFORMED");

    const manifestWithExtras = {
      ...packageValue.manifest,
      "z-extra": true,
      "a-extra": true,
    };
    expectFailureAt(
      loadDeclarativePackage({ ...packageValue, manifest: manifestWithExtras }, options()),
      "/manifest/a-extra",
    );
    expectFailureAt(
      loadDeclarativePackage(
        {
          ...packageValue,
          resources: { ...packageValue.resources, "a-extra": true },
        },
        options(),
      ),
      "/resources/a-extra",
    );
    const resourcesWithoutIcons = Object.fromEntries(
      Object.entries(packageValue.resources).filter(([key]) => key !== "iconSets"),
    );
    expectFailureAt(
      loadDeclarativePackage({ ...packageValue, resources: resourcesWithoutIcons }, options()),
      "/resources/iconSets",
    );
    expectFailureAt(
      loadDeclarativePackage(
        {
          ...packageValue,
          resources: {
            ...packageValue.resources,
            themes: [{ ...packageValue.resources.themes[0], "theme-extra": true }],
          },
        },
        options(),
      ),
      "/resources/themes/0/theme-extra",
    );
  });

  it("escapes safe keys and bounds sensitive and oversized key diagnostics", () => {
    const packageValue = makePackage();
    const escapedKey = "extra~segment/name";
    expectFailureAt(
      loadDeclarativePackage(
        { ...packageValue, manifest: { ...packageValue.manifest, [escapedKey]: true } },
        options(),
      ),
      "/manifest/extra~0segment~1name",
    );

    const sensitiveKey = "password=do-not-display";
    const sensitiveResult = loadDeclarativePackage(
      { ...packageValue, manifest: { ...packageValue.manifest, [sensitiveKey]: true } },
      options(),
    );
    const sensitiveError = expectFailureAt(
      sensitiveResult,
      `/manifest/<key:length=${sensitiveKey.length}>`,
    );
    expect(JSON.stringify(sensitiveError)).not.toContain(sensitiveKey);

    const oversizedKey = "x".repeat(129);
    const oversizedResult = loadDeclarativePackage(
      { ...packageValue, manifest: { ...packageValue.manifest, [oversizedKey]: true } },
      options(),
    );
    const oversizedError = expectFailureAt(oversizedResult, "/manifest/<key:length=129>");
    expect(JSON.stringify(oversizedError)).not.toContain(oversizedKey);
  });

  it("separates source discriminants from closed-shape key failures", () => {
    const packageValue = makePackage();
    expect(
      expectFailureAt(
        loadDeclarativePackage(
          { ...packageValue, source: { kind: "bundled", extra: true } },
          options(),
        ),
        "/source/extra",
      ).code,
    ).toBe("SYTUI_MANIFEST_MALFORMED");
    expectFailureAt(
      loadDeclarativePackage(
        {
          ...packageValue,
          source: { kind: "registry", reference: "example.registry", extra: true },
        },
        options(),
      ),
      "/source/extra",
    );
    expectFailureAt(
      loadDeclarativePackage(
        { ...packageValue, source: { kind: "forged", extra: true } },
        options(),
      ),
      "/source/kind",
    );
  });

  it("reports policy, provenance, and capability key failures at their keys", () => {
    const packageValue = makePackage();
    expect(
      expectFailureAt(
        loadDeclarativePackage(makePackage(), Object.assign(options(), { "policy-extra": true })),
        "/options/policy-extra",
      ).code,
    ).toBe("SYTUI_MANIFEST_MALFORMED");

    expectFailureAt(
      loadDeclarativePackage(makePackage(), {
        ...options(),
        resourceLimits: addUnexpectedKey({}, "limit-extra", 1),
      }),
      "/options/resourceLimits/limit-extra",
    );

    const provenanceRecord: DeclarativeProvenanceRecord = {
      packageId: packageValue.manifest.packageId,
      reference: "example.registry",
      artifactDigest: packageValue.manifest.artifactDigest,
      provenanceDigest: "c".repeat(64),
    };
    const provenanceOptions = options({
      expectedProvenance: addUnexpectedKey(provenanceRecord, "provenance-extra", true),
    });
    expectFailureAt(
      loadDeclarativePackage(packageValue, provenanceOptions),
      "/options/expectedProvenance/provenance-extra",
    );
    const incompleteProvenance = {
      packageId: packageValue.manifest.packageId,
      reference: "example.registry",
      artifactDigest: packageValue.manifest.artifactDigest,
      provenanceDigest: "c".repeat(64),
    };
    Reflect.deleteProperty(incompleteProvenance, "provenanceDigest");
    expectFailureAt(
      loadDeclarativePackage(packageValue, options({ expectedProvenance: incompleteProvenance })),
      "/options/expectedProvenance/provenanceDigest",
    );

    expectFailureAt(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: {
            ...packageValue.manifest,
            capabilityRequests: [
              { capability: "mouse", required: true, scope: "input", "capability-extra": true },
            ],
          },
        },
        options(),
      ),
      "/manifest/capabilityRequests/0/capability-extra",
    );
    expectFailureAt(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: {
            ...packageValue.manifest,
            capabilityRequests: [{ capability: "mouse", required: true }],
          },
        },
        options(),
      ),
      "/manifest/capabilityRequests/0/scope",
    );
  });

  it("reports nested failures with redaction-safe JSON-pointer paths", () => {
    const malformedCapability = "secret-capability-value";
    const capabilityResult = loadDeclarativePackage(
      {
        ...makePackage(),
        manifest: {
          ...makePackage().manifest,
          capabilityRequests: [{ capability: "mouse", required: true, scope: malformedCapability }],
        },
      },
      options(),
    );
    const capabilityError = expectFailureAt(
      capabilityResult,
      "/manifest/capabilityRequests/0/scope",
    );
    expect(JSON.stringify(capabilityError)).not.toContain(malformedCapability);

    const malformedToken = "password=not-for-display";
    const malformedResources = {
      ...RESOURCES,
      recipes: [
        {
          ...RESOURCES.recipes[0],
          variants: [
            {
              ...RESOURCES.recipes[0]?.variants[0],
              values: { background: { secret: malformedToken } },
            },
          ],
        },
      ],
    };
    const resourceResult = loadDeclarativePackage(
      { ...makePackage(), resources: malformedResources },
      options(),
    );
    const resourceError = expectFailureAt(
      resourceResult,
      "/resources/recipes/0/variants/0/values/background",
    );
    expect(JSON.stringify(resourceError)).not.toContain(malformedToken);

    const referenceResult = loadDeclarativePackage(
      {
        ...makePackage(),
        resources: {
          ...RESOURCES,
          themes: [{ ...RESOURCES.themes[0], tokenSetId: "missing-token-set" }],
        },
      },
      options(),
    );
    expectFailureAt(referenceResult, "/resources/themes/0/tokenSetId");

    const digestResult = loadDeclarativePackage(
      {
        ...makePackage(),
        manifest: { ...makePackage().manifest, artifactDigest: "a".repeat(64) },
      },
      options(),
    );
    expectFailureAt(digestResult, "/manifest/artifactDigest");
  });

  it("rejects a changed resource digest and accepts canonical JSON text", () => {
    const packageValue = makePackage();
    const reorderedResources: DeclarativePackageResources = {
      sceneTemplates: packageValue.resources.sceneTemplates,
      iconSets: packageValue.resources.iconSets,
      recipes: packageValue.resources.recipes,
      keymaps: packageValue.resources.keymaps,
      tokenSets: packageValue.resources.tokenSets,
      themes: packageValue.resources.themes,
    };
    expect(computeDeclarativePackageDigest(reorderedResources)).toBe(
      computeDeclarativePackageDigest(packageValue.resources),
    );
    const changedResources = {
      ...packageValue.resources,
      tokenSets: [{ id: "base", values: { text: "changed" }, aliases: {} }],
    };
    const digestResult = loadDeclarativePackage(
      { ...packageValue, resources: changedResources },
      options(),
    );
    expect(digestResult).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });

    const textResult = parseDeclarativePackage(JSON.stringify(packageValue), options());
    expect(textResult).toMatchObject({ ok: true });
  });

  it("requires a valid extension API range and host version", () => {
    const packageValue = makePackage();
    const manifestWithoutApi = Object.fromEntries(
      Object.entries(packageValue.manifest).filter(([key]) => key !== "extensionApi"),
    );
    expect(
      loadDeclarativePackage({ ...packageValue, manifest: manifestWithoutApi }, options()),
    ).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_EXTENSION_API_RANGE_MISSING",
        remedy: "publish the declarative package with an extensionApi range before loading it",
      },
    });
    expect(
      loadDeclarativePackage(
        { ...packageValue, manifest: { ...packageValue.manifest, extensionApi: "~0.4" } },
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_EXTENSION_API_RANGE_INVALID" } });
    expect(
      loadDeclarativePackage(
        { ...packageValue, manifest: { ...packageValue.manifest, extensionApi: ">=0.5 <0.6" } },
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_EXTENSION_API_UNSUPPORTED" } });
    expect(
      loadDeclarativePackage(packageValue, options({ extensionApiVersion: "0.4.0" })),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
  });

  it("reports host policy failures at the affected package field", () => {
    expect(
      expectFailureAt(
        loadDeclarativePackage(
          makePackage(RESOURCES, { kind: "bundled" }, { extensionApi: ">=0.5 <0.6" }),
          options(),
        ),
        "/manifest/extensionApi",
      ).code,
    ).toBe("SYTUI_EXTENSION_API_UNSUPPORTED");
    expect(
      expectFailureAt(
        loadDeclarativePackage(
          makePackage(RESOURCES, { kind: "bundled" }, { platforms: ["linux"] }),
          options({ platform: "darwin" }),
        ),
        "/manifest/platforms",
      ).code,
    ).toBe("SYTUI_PROFILE_UNSUPPORTED");
    expect(
      expectFailureAt(
        loadDeclarativePackage(makePackage(), options({ profile: "other:0.1" })),
        "/manifest/resourceProfile/profileId",
      ).code,
    ).toBe("SYTUI_PROFILE_UNSUPPORTED");
    expect(
      expectFailureAt(
        loadDeclarativePackage(
          makePackage(RESOURCES, { kind: "registry", reference: "example.registry" }),
          options({ expectedSource: { kind: "registry", reference: "example.registry" } }),
        ),
        "/manifest/provenanceDigest",
      ).code,
    ).toBe("SYTUI_HASH_MISMATCH");
    expect(
      expectFailureAt(
        loadDeclarativePackage(makePackage(), options({ capabilities: [] })),
        "/manifest/capabilityRequests/0/capability",
      ).code,
    ).toBe("SYTUI_REQUIRED_FEATURE_UNAVAILABLE");
  });

  it("keeps manifest identity, declarative class, and SPDX license boundaries closed", () => {
    const packageValue = makePackage();
    const componentManifest = { ...packageValue.manifest, extensionClass: "component" as const };
    expect(
      loadDeclarativePackage({ ...packageValue, manifest: componentManifest }, options()),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: { ...packageValue.manifest, licenseExpression: "file://local" },
        },
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: { ...packageValue.manifest, licenseExpression: "MIT $$$" },
        },
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        makePackage(RESOURCES, { kind: "bundled" }, { semanticHash: "b".repeat(64) }),
        options({ expectedSemanticHash: "b".repeat(64) }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
  });

  it("enforces package and manifest resource limits", () => {
    const result = loadDeclarativePackage(
      makePackage(),
      options({ resourceLimits: { tokenValues: 1 } }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });

    const oversizedProfile = makePackage(
      RESOURCES,
      { kind: "bundled" },
      {
        resourceProfile: {
          ...RESOURCE_PROFILE,
          memoryBytes: DEFAULT_DECLARATIVE_PACKAGE_LIMITS.memoryBytes + 1,
        },
      },
    );
    const profileResult = loadDeclarativePackage(oversizedProfile, options());
    expect(profileResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
    expect(
      loadDeclarativePackage(makePackage(), options({ resourceLimits: { themes: -1 } })),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(
      loadDeclarativePackage(
        makePackage(
          RESOURCES,
          { kind: "bundled" },
          {
            resourceProfile: { ...RESOURCE_PROFILE, sceneNodes: 1 },
          },
        ),
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });
    const aliasResources: DeclarativePackageResources = {
      ...RESOURCES,
      tokenSets: [{ id: "base", values: {}, aliases: { text: "surface" } }],
    };
    expect(
      loadDeclarativePackage(
        makePackage(aliasResources),
        options({ resourceLimits: { tokenValues: 0 } }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });
  });

  it("preserves distinct capability scopes from the extension contract", () => {
    const packageValue = makePackage(
      RESOURCES,
      { kind: "bundled" },
      {
        capabilityRequests: [
          { capability: "mouse", required: true, scope: "input" },
          { capability: "mouse", required: false, scope: "hover" },
        ],
      },
    );
    expect(loadDeclarativePackage(packageValue, options())).toMatchObject({
      ok: true,
      value: {
        grantedCapabilities: ["mouse"],
        grantedCapabilityScopes: [{ capability: "mouse", scope: "input" }],
      },
    });
  });

  it("rejects an unknown declarative capability scope before grants are resolved", () => {
    const validPackage = makePackage(RESOURCES, { kind: "bundled" });
    const packageValue: unknown = {
      ...validPackage,
      manifest: {
        ...validPackage.manifest,
        capabilityRequests: [{ capability: "mouse", required: true, scope: "forged" }],
      },
    };

    expect(loadDeclarativePackage(packageValue, options())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
  });

  it("rejects a required declarative capability that escalates beyond its host scope", () => {
    const packageValue = makePackage(
      RESOURCES,
      { kind: "bundled" },
      { capabilityRequests: [{ capability: "mouse", required: true, scope: "global" }] },
    );

    expect(loadDeclarativePackage(packageValue, options())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("requires provenance metadata for registry packages", () => {
    const registryPackage = makePackage(RESOURCES, {
      kind: "registry",
      reference: "example.registry",
    });

    expect(loadDeclarativePackage(registryPackage, options())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_HASH_MISMATCH" },
    });
  });

  it("binds registry provenance to a host-trusted digest or identity record", () => {
    const provenanceDigest = "c".repeat(64);
    const registryPackage = makePackage(
      RESOURCES,
      { kind: "registry", reference: "example.registry" },
      { provenanceDigest },
    );
    const expectedRecord = {
      packageId: registryPackage.manifest.packageId,
      reference: "example.registry",
      artifactDigest: registryPackage.manifest.artifactDigest,
      provenanceDigest,
    };

    expect(
      loadDeclarativePackage(
        registryPackage,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenanceDigest: provenanceDigest,
        }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_HASH_MISMATCH" },
    });
    expect(
      loadDeclarativePackage(
        registryPackage,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenance: expectedRecord,
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      loadDeclarativePackage(
        registryPackage,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenanceDigest: "d".repeat(64),
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
    expect(
      loadDeclarativePackage(
        registryPackage,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenance: { ...expectedRecord, packageId: "forged.package" },
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
    expect(
      loadDeclarativePackage(
        registryPackage,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenance: {
            ...expectedRecord,
            artifactDigest: "e".repeat(64),
          },
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
    expect(
      loadDeclarativePackage(
        registryPackage,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenance: { ...expectedRecord, reference: "other.registry" },
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
    expect(
      loadDeclarativePackage(
        registryPackage,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenanceDigest: "d".repeat(64),
          expectedProvenance: expectedRecord,
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
  });

  it("denies terminal authority and degrades optional forbidden capabilities", () => {
    const optionalTerminal = makePackage(
      RESOURCES,
      { kind: "bundled" },
      { capabilityRequests: [{ capability: "terminal.write", required: false, scope: "output" }] },
    );
    expect(
      loadDeclarativePackage(optionalTerminal, options({ capabilities: ["terminal.write"] })),
    ).toMatchObject({
      ok: true,
      value: { grantedCapabilities: [], grantedCapabilityScopes: [] },
    });

    const requiredTerminal = makePackage(
      RESOURCES,
      { kind: "bundled" },
      { capabilityRequests: [{ capability: "terminal.write", required: true, scope: "output" }] },
    );
    expect(
      loadDeclarativePackage(requiredTerminal, options({ capabilities: ["terminal.write"] })),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_CAPABILITY_DENIED" },
    });

    const nonZeroTerminalBudget = makePackage(
      RESOURCES,
      { kind: "bundled" },
      { resourceProfile: { ...RESOURCE_PROFILE, terminalOperations: 1 } },
    );
    expect(loadDeclarativePackage(nonZeroTerminalBudget, options())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_TERMINAL_AUTHORITY_DENIED" },
    });
  });

  it("keeps migration revisions canonical decimal integers", () => {
    const packageValue = makePackage();
    for (const stateSchemaRevision of ["01", "1.0", "18446744073709551616"]) {
      const result = loadDeclarativePackage(
        {
          ...packageValue,
          manifest: { ...packageValue.manifest, stateSchemaRevision },
        },
        options(),
      );
      expect(result).toMatchObject({ ok: false });
    }
    expect(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: {
            ...packageValue.manifest,
            artifactVersion: "1.0",
            stateSchemaRevision: "1",
          },
        },
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
  });

  it("refuses unsupported contract ranges, platforms, profiles, and required capabilities", () => {
    expect(
      loadDeclarativePackage(makePackage(), options({ contractRange: ">=0.1 <0.2" })),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_CONTRACT_REVISION_UNSUPPORTED" },
    });
    expect(
      loadDeclarativePackage(
        makePackage(),
        options({ contractRange: "0.2", supportedContractRange: "0.1" }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        makePackage(),
        options({
          contractRange: SYTUI_CORE_REVISION,
          supportedContractRange: SYTUI_CORE_REVISION,
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        makePackage(RESOURCES, { kind: "bundled" }, { platforms: ["darwin"] }),
        options({ platform: "linux" }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_PROFILE_UNSUPPORTED" },
    });
    expect(loadDeclarativePackage(makePackage(), options({ profile: "other:0.1" }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_PROFILE_UNSUPPORTED" },
    });
    expect(loadDeclarativePackage(makePackage(), options({ capabilities: [] }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("refuses to infer a contract range when the host omits one", () => {
    const missingRange: DeclarativeLoaderOptions = {
      platform: "darwin",
      profile: "default:0.1",
      expectedSource: { kind: "bundled" },
      capabilities: ["mouse"],
    };

    expect(loadDeclarativePackage(makePackage(), missingRange)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
  });

  it("requires a closed host-owned expected source identity", () => {
    const missingSource = options();
    Reflect.deleteProperty(missingSource, "expectedSource");
    expect(
      expectFailureAt(
        loadDeclarativePackage(makePackage(), missingSource),
        "/options/expectedSource",
      ).code,
    ).toBe("SYTUI_MANIFEST_MALFORMED");

    const malformedSource = options();
    Object.defineProperty(malformedSource, "expectedSource", {
      configurable: true,
      enumerable: true,
      value: { kind: "forged" },
      writable: true,
    });
    expect(
      expectFailureAt(
        loadDeclarativePackage(makePackage(), malformedSource),
        "/options/expectedSource/kind",
      ).code,
    ).toBe("SYTUI_MANIFEST_MALFORMED");
  });

  it("requires explicit dev mode for mutable local paths", () => {
    const local = makePackage(RESOURCES, { kind: "local", path: "./theme.json" });
    expect(
      loadDeclarativePackage(
        local,
        options({ expectedSource: { kind: "local", path: "./theme.json" } }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(
      loadDeclarativePackage(
        local,
        options({ expectedSource: { kind: "local", path: "./theme.json" }, devMode: true }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      loadDeclarativePackage(
        makePackage(RESOURCES, { kind: "local", path: "theme\u0000.json" }),
        options({ expectedSource: { kind: "local", path: "theme\u0000.json" }, devMode: true }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
  });

  it("binds package source metadata to host acquisition identity", () => {
    const provenanceDigest = "c".repeat(64);
    const registryPackage = makePackage(
      RESOURCES,
      { kind: "registry", reference: "example.registry" },
      { provenanceDigest },
    );
    const expectedProvenance = {
      packageId: registryPackage.manifest.packageId,
      reference: "example.registry",
      artifactDigest: registryPackage.manifest.artifactDigest,
      provenanceDigest,
    };
    const forgedSource = { ...registryPackage, source: { kind: "bundled" as const } };

    expect(
      loadDeclarativePackage(
        forgedSource,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenance,
        }),
      ),
    ).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_HASH_MISMATCH",
        received: ["<invalid-at:/source/kind>"],
      },
    });

    const wrongReference = {
      ...registryPackage,
      source: { kind: "registry" as const, reference: "other.registry" },
    };
    expect(
      loadDeclarativePackage(
        wrongReference,
        options({
          expectedSource: { kind: "registry", reference: "example.registry" },
          expectedProvenance,
        }),
      ),
    ).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_HASH_MISMATCH",
        received: ["<invalid-at:/source/reference>"],
      },
    });
  });
});
