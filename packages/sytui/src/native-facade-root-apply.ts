import type { NativeOrchestrator } from "@sytui/host-node";

import type { NativeRootCommit } from "./native-root.ts";

export interface NativeFacadeRootApplyOptions {
  readonly appliedRootEpoch: () => bigint;
  readonly committedViewport: { columns: number; rows: number };
  readonly committedViewportEpoch: () => bigint;
  readonly notifySourceCommit: (source: string) => void;
  readonly orchestrator: NativeOrchestrator | null;
  readonly preparedRootCommit: () => NativeRootCommit | null;
  readonly requestBackgroundDrain: () => void;
  readonly rootEpoch: () => bigint;
  readonly setAppliedRootEpoch: (epoch: bigint) => void;
  readonly setCommittedViewportEpoch: (epoch: bigint) => void;
  readonly setNativeViewportEpoch: (epoch: bigint) => void;
  readonly setPreparedRootCommit: (commit: NativeRootCommit | null) => void;
  readonly setRootEpoch: (epoch: bigint) => void;
  readonly viewport: { readonly columns: number; readonly rows: number };
  readonly viewportEpoch: () => bigint;
}

export function applyNativeFacadeRootCommit(
  commit: NativeRootCommit,
  options: NativeFacadeRootApplyOptions,
): void {
  if (commit.phase === "prepared") {
    if (commit.epoch > options.rootEpoch()) {
      options.setRootEpoch(commit.epoch);
      options.setPreparedRootCommit(commit);
    }
    return;
  }
  if (commit.epoch <= options.appliedRootEpoch()) return;
  options.setAppliedRootEpoch(commit.epoch);
  if (commit.epoch > options.rootEpoch()) options.setRootEpoch(commit.epoch);
  if (options.preparedRootCommit()?.epoch === commit.epoch) {
    options.setPreparedRootCommit(null);
  }
  const viewport = commit.viewport ?? options.viewport;
  const viewportChanged =
    options.committedViewport.columns !== viewport.columns ||
    options.committedViewport.rows !== viewport.rows;
  options.committedViewport.columns = viewport.columns;
  options.committedViewport.rows = viewport.rows;
  if (viewport.columns === options.viewport.columns && viewport.rows === options.viewport.rows) {
    options.setCommittedViewportEpoch(options.viewportEpoch());
    options.setNativeViewportEpoch(options.viewportEpoch());
  }
  const orchestrator = options.orchestrator;
  if (orchestrator === null) return;
  if (viewportChanged) orchestrator.resize(viewport.columns, viewport.rows);
  options.notifySourceCommit("committed-root");
  options.requestBackgroundDrain();
}
