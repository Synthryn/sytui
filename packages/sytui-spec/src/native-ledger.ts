/** The native mutation/event boundary has its own revision identity. */
export const SYTUI_NATIVE_SLICE_CONTRACT_ID = "sytui.native.slice" as const;
export const SYTUI_NATIVE_SLICE_REVISION = "0.1" as const;
export const SYTUI_NATIVE_SLICE_SPEC_REVISION = "0.8" as const;
export const SYTUI_NATIVE_SLICE_PROTOCOL_REVISION = Object.freeze({
  major: 0,
  minor: 1,
});

export interface NativeSliceRevisionLedgerEntry {
  readonly contractId: typeof SYTUI_NATIVE_SLICE_CONTRACT_ID;
  readonly revision: typeof SYTUI_NATIVE_SLICE_REVISION;
  readonly specRevision: typeof SYTUI_NATIVE_SLICE_SPEC_REVISION;
  readonly protocolRevision: typeof SYTUI_NATIVE_SLICE_PROTOCOL_REVISION;
  readonly manifestDigest: string;
}

export interface NativeSliceRevisionLedger {
  readonly ledgerRevision: typeof SYTUI_NATIVE_SLICE_REVISION;
  readonly hashAlgorithm: "sha256";
  readonly entries: readonly NativeSliceRevisionLedgerEntry[];
}

export const TRUSTED_NATIVE_SLICE_REVISION_LEDGER: NativeSliceRevisionLedger = Object.freeze({
  ledgerRevision: SYTUI_NATIVE_SLICE_REVISION,
  hashAlgorithm: "sha256",
  entries: Object.freeze([
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: SYTUI_NATIVE_SLICE_REVISION,
      specRevision: SYTUI_NATIVE_SLICE_SPEC_REVISION,
      protocolRevision: SYTUI_NATIVE_SLICE_PROTOCOL_REVISION,
      manifestDigest: "8751681cfbd07190a659426a880f5fc7c3094357804525837fdba821e4f87ef7",
    }),
  ]),
});
