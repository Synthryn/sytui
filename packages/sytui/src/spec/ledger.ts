interface RevisionLedgerEntry {
  readonly contractId: "sytui.core";
  readonly revision:
    | "0.1"
    | "0.2"
    | "0.3"
    | "0.4"
    | "0.5"
    | "0.6"
    | "0.7"
    | "0.8"
    | "0.9"
    | "0.10"
    | "0.11"
    | "0.12"
    | "0.13"
    | "0.14"
    | "0.15"
    | "0.16";
  readonly manifestDigest: string;
}

export interface RevisionLedger {
  readonly ledgerRevision: "0.16";
  readonly hashAlgorithm: "sha256";
  readonly entries: readonly RevisionLedgerEntry[];
}

export const TRUSTED_REVISION_LEDGER: RevisionLedger = Object.freeze({
  ledgerRevision: "0.16",
  hashAlgorithm: "sha256",
  entries: Object.freeze([
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.1",
      manifestDigest: "504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.2",
      manifestDigest: "6492c7d6abcf11ed3b6d61c8276e69dd7be0d35092e6d458a1f4190737268031",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.3",
      manifestDigest: "54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.4",
      manifestDigest: "87741508fa9f2e3ed4c759bafc1366e3afe6e5235ba8f262ef3c1f33c38f8781",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.5",
      manifestDigest: "0ca647f42afe31414b122876c37c8d1cc849905957baa7eb980d2d4211c74acb",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.6",
      manifestDigest: "279b09fcb891039cc4c74096941242fe97f88673d81a8b4c3557982b4021bb89",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.7",
      manifestDigest: "32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.8",
      manifestDigest: "ce03953d55e5a3e270c256e9cba84a335c4c6f4f43ea8bac6b1b233d7af4ce01",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.9",
      manifestDigest: "e2865871bb376847b249d207da7b29bdadbd1c8c13a68a9d1b3aacb7e2e8125a",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.10",
      manifestDigest: "6d96460cf3d999def037c9830a843b5bec93a5f5c3d0eb963ccc08f07aea0767",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.11",
      manifestDigest: "465ed3d9077c40e4af5e7af336927b901b75d8b873ad7f9ca4b7528f43245287",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.12",
      manifestDigest: "180d3d02870cfebcb4144eb1a42aa0df2ad52f53be1475f6f6c847ba4382cbe9",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.13",
      manifestDigest: "e9615dc63f892e6c0d784b329dd3f0cfeacf438b76d2fda4dc878848db786702",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.14",
      manifestDigest: "ea1e5ab57f8975df964879b618f534257b4e7fd491d97bcf600a1f8bbb071cff",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.15",
      manifestDigest: "be4a6e81335c6138713cebb4fd8292c609547ce2b9803c95afebf4ac26a58e78",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.16",
      manifestDigest: "68a564e1d1d1c9cf7e2c141150b6055f976cca3bd6696ee6370152f2ac1f5e33",
    }),
  ]),
});
