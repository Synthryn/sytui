import { cpus } from "node:os";

import { canonicalJson, sha256Text } from "./validator.ts";
import type {
  PairedAdapterManifest,
  PairedBenchmarkAdapter,
  PairedEngine,
  PairedEnvironmentEvidence,
  PairedProvenance,
  PairedRuntimeEvidence,
} from "./types.ts";

const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const REVISION_PATTERN = /^[A-Za-z0-9._:/-]{1,256}$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

export class PairedAdapterValidationError extends Error {
  readonly code = "SYTUI_PAIRED_ADAPTER_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "PairedAdapterValidationError";
  }
}

function isEngine(value: unknown): value is PairedEngine {
  return value === "sytui" || value === "opentui";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function requiredString(value: unknown, label: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new PairedAdapterValidationError(`${label} is malformed`);
  }
  return value;
}

export function validatePairedAdapterManifest(value: unknown): PairedAdapterManifest {
  if (!isRecord(value))
    throw new PairedAdapterValidationError("adapter manifest must be an object");
  const manifest = Object.freeze({
    adapterId: requiredString(value.adapterId, "adapterId", IDENTIFIER_PATTERN),
    adapterRevision: requiredString(value.adapterRevision, "adapterRevision", REVISION_PATTERN),
    artifactHash: requiredString(value.artifactHash, "artifactHash", HASH_PATTERN),
    engine: value.engine,
    lockHash: requiredString(value.lockHash, "lockHash", HASH_PATTERN),
    sourceHash: requiredString(value.sourceHash, "sourceHash", HASH_PATTERN),
    sourceRevision: requiredString(value.sourceRevision, "sourceRevision", REVISION_PATTERN),
  });
  if (!isEngine(manifest.engine)) {
    throw new PairedAdapterValidationError("engine must be sytui or opentui");
  }
  return Object.freeze({ ...manifest, engine: manifest.engine });
}

export function validatePairedAdapter(value: unknown): PairedBenchmarkAdapter {
  if (!isRecord(value)) throw new PairedAdapterValidationError("adapter must be an object");
  const manifest = validatePairedAdapterManifest(value.manifest);
  if (typeof value.run !== "function") {
    throw new PairedAdapterValidationError(`${manifest.adapterId} must expose a run function`);
  }
  return value as unknown as PairedBenchmarkAdapter;
}

function identityHashes(adapters: Readonly<Record<PairedEngine, PairedAdapterManifest>>) {
  return Object.freeze({
    artifact: Object.freeze({
      opentui: adapters.opentui.artifactHash,
      sytui: adapters.sytui.artifactHash,
    }),
    environment: "",
    lock: Object.freeze({ opentui: adapters.opentui.lockHash, sytui: adapters.sytui.lockHash }),
    runtime: "",
    source: Object.freeze({
      opentui: adapters.opentui.sourceHash,
      sytui: adapters.sytui.sourceHash,
    }),
  });
}

export interface PairedProvenanceOptions {
  readonly cwd?: string;
  readonly cpu?: string;
  readonly node?: string;
  readonly platform?: string;
  readonly architecture?: string;
}

function runtimeEvidence(options: PairedProvenanceOptions): PairedRuntimeEvidence {
  const node = options.node ?? process.version;
  const platform = options.platform ?? process.platform;
  const architecture = options.architecture ?? process.arch;
  const payload = { architecture, node, platform };
  return Object.freeze({ ...payload, hash: sha256Text(canonicalJson(payload)) });
}

function environmentEvidence(options: PairedProvenanceOptions): PairedEnvironmentEvidence {
  const cwd = options.cwd ?? process.cwd();
  const cpu = options.cpu ?? cpus()[0]?.model ?? "unknown";
  const payload = { cpu, cwd };
  return Object.freeze({ ...payload, hash: sha256Text(canonicalJson(payload)) });
}

export function createPairedProvenance(
  adapters: readonly PairedBenchmarkAdapter[],
  options: PairedProvenanceOptions = {},
): PairedProvenance {
  if (adapters.length !== 2) {
    throw new PairedAdapterValidationError("exactly two adapters are required");
  }
  const validated = adapters.map((adapter) => validatePairedAdapter(adapter));
  const sytui = validated.find((adapter) => adapter.manifest.engine === "sytui");
  const opentui = validated.find((adapter) => adapter.manifest.engine === "opentui");
  if (sytui === undefined || opentui === undefined) {
    throw new PairedAdapterValidationError("one sytui and one opentui adapter are required");
  }
  if (sytui.manifest.adapterId === opentui.manifest.adapterId) {
    throw new PairedAdapterValidationError("adapter IDs must be unique");
  }
  const runtime = runtimeEvidence(options);
  const environment = environmentEvidence(options);
  const adapterManifests = Object.freeze({
    opentui: opentui.manifest,
    sytui: sytui.manifest,
  });
  const hashes = identityHashes(adapterManifests);
  const completeHashes = Object.freeze({
    ...hashes,
    environment: environment.hash,
    runtime: runtime.hash,
  });
  return Object.freeze({
    adapters: adapterManifests,
    environment,
    hashes: completeHashes,
    runtime,
  });
}
