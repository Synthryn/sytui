import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  SYTUI_NATIVE_SLICE_CONTRACT_ID,
  SYTUI_NATIVE_SLICE_REVISION,
  TRUSTED_NATIVE_SLICE_REVISION_LEDGER,
  verifyNativeSliceManifest,
} from "../src/native-ledger.ts";
import { parseJsonStrict, serializeCanonicalJson } from "../src/json.ts";
import { verifyManifest } from "../src/manifest.ts";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const contractManifestPath = resolve(repositoryRoot, "spec/sytui/manifest.json");
const manifestPath = resolve(repositoryRoot, "spec/sytui/native-slice-manifest.json");
const ledgerPath = resolve(repositoryRoot, "spec/sytui/native-revision-ledger.json");

function readJson(path, label) {
  const parsed = parseJsonStrict(readFileSync(path, "utf8"));
  if (!parsed.ok) throw new Error(`${label} is invalid JSON: ${parsed.error.code}`);
  return parsed.value;
}

const contractManifest = verifyManifest(readJson(contractManifestPath, "contract manifest"));
if (!contractManifest.ok) {
  throw new Error(`contract manifest is not trusted: ${contractManifest.error.code}`);
}

const manifest = verifyNativeSliceManifest(readJson(manifestPath, "native slice manifest"));
if (!manifest.ok) {
  throw new Error(
    `native slice TypeScript mirror disagrees with its manifest: ${manifest.error.code}`,
  );
}
if (
  manifest.value.contractId !== SYTUI_NATIVE_SLICE_CONTRACT_ID ||
  manifest.value.revision !== SYTUI_NATIVE_SLICE_REVISION ||
  manifest.value.specRevision !== contractManifest.value.revision
) {
  throw new Error("native slice and semantic contract revisions disagree");
}

const ledger = readJson(ledgerPath, "native revision ledger");
if (
  serializeCanonicalJson(ledger) !== serializeCanonicalJson(TRUSTED_NATIVE_SLICE_REVISION_LEDGER)
) {
  throw new Error("native revision ledger disagrees with the TypeScript mirror");
}

execFileSync(
  "cargo",
  ["test", "--locked", "-p", "sytui-protocol", "--test", "native_slice_manifest", "--quiet"],
  { cwd: repositoryRoot, stdio: "inherit" },
);

process.stdout.write("protocol/spec equivalence is clean\n");
