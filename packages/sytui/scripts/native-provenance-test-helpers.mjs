import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

import { assertNativeArtifactAttestation } from "./native-provenance.mjs";

export function assertBoundProvenanceMutations({
  provenancePath,
  metadataPath,
  options,
  validMetadata,
  validProvenance,
}) {
  const writeBoundProvenance = (provenance) => {
    writeFileSync(provenancePath, JSON.stringify(provenance));
    const bytes = readFileSync(provenancePath);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const metadata = JSON.parse(validMetadata);
    metadata.nativeBuildProvenanceSha256 = digest;
    metadata.buildRecords.provenance.sha256 = digest;
    metadata.buildRecords.provenance.bytes = bytes.byteLength;
    writeFileSync(metadataPath, JSON.stringify(metadata));
  };
  const provenanceMutations = [
    {
      mutate: (value) => {
        value.source.config.sha256 = "d".repeat(64);
      },
      error: /source binding is stale/u,
    },
    {
      mutate: (value) => {
        value.reproducibility.sourceDateEpoch = "1";
      },
      error: /reproducibility is stale/u,
    },
    {
      mutate: (value) => {
        value.notices.files.at(-1).sha256 = "e".repeat(64);
      },
      error: /notice binding is stale/u,
    },
    {
      mutate: (value) => {
        value.notices.files[0].sha256 = "f".repeat(64);
      },
      error: /notice binding is stale/u,
    },
  ];
  for (const { mutate, error } of provenanceMutations) {
    const mutated = JSON.parse(validProvenance);
    mutate(mutated);
    writeBoundProvenance(mutated);
    assert.throws(() => assertNativeArtifactAttestation(options), error);
  }
}
