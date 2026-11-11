import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  negotiateCompatibility,
  parseJsonStrict,
  verifyManifest,
  type CompatibilityRequest,
  type CompatibilitySupport,
  type ContractManifest,
} from "../../src/spec/index.ts";

const manifest = loadManifest();

const INVALID_PRERELEASE_VERSIONS = ["1.2.3-01", "1.2.3-00", "1.2.3-alpha.01"] as const;

const VALID_VERSIONS = [
  "1.2.3-0",
  "1.2.3-1",
  "1.2.3-alpha01",
  "1.2.3-x-y",
  "1.2.3+001",
  "1.2.3-alpha.1+build.001",
] as const;

describe("compatibility package SemVer prerelease validation", () => {
  it.each(INVALID_PRERELEASE_VERSIONS)("rejects %s on the support axis", (version) => {
    expect(failureCode(version, "1.2.3")).toBe("SYTUI_NEGOTIATION_MALFORMED");
  });

  it.each(INVALID_PRERELEASE_VERSIONS)("rejects %s on the request axis", (version) => {
    expect(failureCode("1.2.3", version)).toBe("SYTUI_NEGOTIATION_MALFORMED");
  });

  it.each(VALID_VERSIONS)("accepts %s on both axes", (version) => {
    expect(negotiate(version, version).ok).toBe(true);
  });

  it("retains the package-version length bound on both axes", () => {
    const version = `1.2.3+${"a".repeat(123)}`;

    expect(version.length).toBe(129);
    expect(failureCode(version, "1.2.3")).toBe("SYTUI_NEGOTIATION_MALFORMED");
    expect(failureCode("1.2.3", version)).toBe("SYTUI_NEGOTIATION_MALFORMED");
  });
});

function negotiate(supportVersion: string, requestVersion: string) {
  return negotiateCompatibility(
    manifest,
    support(supportVersion),
    request(manifest, requestVersion),
  );
}

function failureCode(supportVersion: string, requestVersion: string): string | undefined {
  const result = negotiate(supportVersion, requestVersion);
  return result.ok ? undefined : result.error.code;
}

function support(version: string): CompatibilitySupport {
  return {
    generation: "7",
    package: { packageId: "@sytui/spec", version },
    adapters: [],
    features: manifest.requiredFeatures,
    profiles: [],
    capabilities: [],
  };
}

function request(manifestValue: ContractManifest, version: string): CompatibilityRequest {
  return {
    generation: "7",
    package: { packageId: "@sytui/spec", version },
    spec: {
      contractId: manifestValue.contractId,
      revision: manifestValue.revision,
      semanticHash: manifestValue.semanticHash,
    },
    adapters: [],
    requiredFeatures: [],
    optionalFeatures: [],
    profiles: [],
    capabilities: [],
  };
}

function loadManifest(): ContractManifest {
  const parsed = parseJsonStrict(
    readFileSync(new URL("../../../../spec/sytui/manifest.json", import.meta.url), "utf8"),
  );
  if (!parsed.ok) throw new Error(`strict fixture parse failed: ${parsed.error.code}`);

  const verified = verifyManifest(parsed.value);
  if (!verified.ok) throw new Error(`manifest verification failed: ${verified.error.code}`);
  return verified.value;
}
