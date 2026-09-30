import process from "node:process";

import { createNativeSession } from "@sytui/host-node";
import { createApp } from "sytui";
import {
  APP_FRAME_OCCLUSION_THEME,
  APP_FRAME_OCCLUSION_VIEWPORT,
  createConditionalBackgroundSource,
  createAppFrameOcclusionSource,
} from "./fixtures/app-frame-occlusion.ts";
import { testRender } from "@sytui/testing";

const OSC_PREFIX = "\u001b]9;sytui-app-frame-occlusion:";
const OSC_SUFFIX = "\u0007";
const probeKind = process.env.SYTUI_TEST_PROBE_KIND ?? "overlay";
const conditionalProbe = probeKind === "conditional-background";
const TARGET = Object.freeze(conditionalProbe ? { column: 7, row: 0 } : { column: 1, row: 11 });
const CELL_INDEX = TARGET.row * APP_FRAME_OCCLUSION_VIEWPORT.columns + TARGET.column;
const noColor = process.env.NO_COLOR === "1";
const cursorAuthority = process.env.SYTUI_TEST_CURSOR_AUTHORITY ?? "configured";
const source = conditionalProbe
  ? createConditionalBackgroundSource()
  : createAppFrameOcclusionSource();
const session = createNativeSession({ headless: false });
let component;
let rejectedReceipt = null;
const environment = {
  dimensions: APP_FRAME_OCCLUSION_VIEWPORT,
  inputIsTTY: true,
  noColor,
  outputIsTTY: true,
  platform: process.platform,
  rawModeAvailable: true,
  term: process.env.TERM ?? "xterm-256color",
};
if (cursorAuthority === "configured") {
  environment.capabilities = { cursor: true, mouse: true, route: "direct" };
}
const app = createApp({
  advanced: {
    environment: {
      ...environment,
    },
    mouseCapture: "capture",
    nativeSession: session,
  },
  source,
  theme: APP_FRAME_OCCLUSION_THEME,
  render: { defaultViewport: APP_FRAME_OCCLUSION_VIEWPORT },
});

try {
  try {
    await app.start();
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (
      cursorAuthority !== "unknown" ||
      !message.includes("SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED")
    ) {
      throw cause;
    }
    rejectedReceipt = {
      stage: "rejected",
      error: message,
      appState: app.snapshot.state,
      nativeSessionDisposed: session.isDisposed(),
      appliedCommit: session.lastAppliedCommit?.() ?? null,
      sourceState: source.getSnapshot(),
    };
  }
  if (rejectedReceipt === null) {
    const appStyleEnvironment = app.styleEnvironment;
    const capabilitySnapshot = app.capabilities.snapshot;
    const nativeTerminalObservation = session.terminalObservation?.call(session) ?? null;
    const appInitial = appliedCommit(session);
    const routeBinding = {
      capabilityRoute: capabilitySnapshot.route,
      capabilityRouteGeneration: capabilitySnapshot.routeGeneration,
      cursorEvidence:
        capabilitySnapshot.evidence.find((evidence) => evidence.feature === "cursor") ?? null,
      nativeHostRoute: nativeTerminalObservation?.hostRoute ?? null,
      nativeHostRouteGeneration: nativeTerminalObservation?.hostRouteGeneration ?? null,
    };
    const terminalEnvironment = {
      columns: process.stdout.columns,
      colorTerm: process.env.COLORTERM ?? null,
      isTTY: process.stdout.isTTY === true,
      noColor: process.env.NO_COLOR ?? null,
      rows: process.stdout.rows,
      term: process.env.TERM ?? null,
    };
    if (conditionalProbe) {
      source.updateState((state) => ({ ...state, open: true }));
      await app.whenIdle();
      const receipt = {
        stage: "open",
        probeKind,
        conditionalBackgroundActive: noColor,
        viewport: APP_FRAME_OCCLUSION_VIEWPORT,
        target: TARGET,
        state: source.getSnapshot(),
        appSnapshot: app.snapshot,
        terminalEnvironment,
        styleEnvironment: { app: appStyleEnvironment },
        routeBinding,
        artifactIdentity: compactArtifactIdentity(session.artifactIdentity),
        app: {
          initial: compactAppliedCommit(appInitial, TARGET),
          open: compactAppliedCommit(appliedCommit(session), TARGET),
        },
      };
      process.stdout.write(`${OSC_PREFIX}${JSON.stringify(receipt)}${OSC_SUFFIX}`);
      await waitForContinue();
    } else {
      component = testRender(source, {
        theme: APP_FRAME_OCCLUSION_THEME,
        viewport: APP_FRAME_OCCLUSION_VIEWPORT,
        styleEnvironment: appStyleEnvironment,
      });
      const componentInitial = component.output.frame;
      const componentAppliedInitial = component.output.native.applied;
      source.updateState((state) => ({ ...state, drawerOpen: true }));
      const idle = await component.idle();
      if (!idle.ok) throw new Error(`component renderer did not settle: ${idle.error.code}`);
      await app.whenIdle();

      const componentFrame = component.output.frame;
      const componentAppliedOpen = component.output.native.applied;
      const componentCell = componentFrame.cells[CELL_INDEX];
      const componentStyle =
        componentCell?.kind === "empty"
          ? componentFrame.styles.find((style) => style.id === componentCell.styleId)
          : undefined;
      const receipt = {
        stage: "open",
        probeKind,
        viewport: APP_FRAME_OCCLUSION_VIEWPORT,
        target: TARGET,
        state: source.getSnapshot(),
        appSnapshot: app.snapshot,
        terminalEnvironment,
        styleEnvironment: {
          app: appStyleEnvironment,
          component: appStyleEnvironment,
        },
        routeBinding,
        artifactIdentity: compactArtifactIdentity(session.artifactIdentity),
        component: {
          initial: compactCellFrame(componentInitial),
          nativeAppliedInitial: compactAppliedCommit(componentAppliedInitial),
          open: {
            ...compactCellFrame(componentFrame),
            cellBackground: componentStyle?.background ?? null,
          },
          nativeAppliedOpen: compactAppliedCommit(componentAppliedOpen),
          sectionsBackground: component.output.scene.nodes.find(
            (node) => node.semantics?.name === "sections" && node.semantics.role === "list",
          )?.style.paint.background,
        },
        app: {
          initial: compactAppliedCommit(appInitial),
          open: compactAppliedCommit(appliedCommit(session)),
        },
      };

      process.stdout.write(`${OSC_PREFIX}${JSON.stringify(receipt)}${OSC_SUFFIX}`);
      await waitForContinue();
    }
  }
} finally {
  try {
    await app.close();
  } finally {
    try {
      component?.dispose();
    } finally {
      try {
        source.dispose();
      } finally {
        session.dispose();
      }
    }
  }
}

if (rejectedReceipt !== null) {
  process.stdout.write(`${OSC_PREFIX}${JSON.stringify(rejectedReceipt)}${OSC_SUFFIX}`);
}
process.stdout.write(`${OSC_PREFIX}${JSON.stringify({ stage: "closed" })}${OSC_SUFFIX}`);

function waitForContinue() {
  return new Promise((resolve) => {
    process.stdin.once("data", () => {
      process.stdin.pause();
      resolve();
    });
    process.stdin.resume();
  });
}

function appliedCommit(nativeSession) {
  const applied = nativeSession.lastAppliedCommit?.();
  if (applied === undefined || applied === null) {
    throw new Error("native app render did not publish an applied commit witness");
  }
  return applied;
}

function compactArtifactIdentity(identity) {
  if (identity === undefined || identity === null) return null;
  return {
    cell: identity.cell ?? null,
    target: identity.target ?? null,
    runtimeAbi: identity.runtimeAbi ?? null,
    sourceRevision: identity.sourceRevision ?? null,
    sha256: identity.sha256 ?? null,
  };
}

function compactCellFrame(frame, target = TARGET) {
  const cellIndex = target.row * APP_FRAME_OCCLUSION_VIEWPORT.columns + target.column;
  return {
    columns: frame.columns,
    rows: frame.rows,
    cell: frame.cells[cellIndex] ?? null,
    rowText: frame.spans
      .filter((span) => span.row === target.row)
      .toSorted((left, right) => left.column - right.column)
      .map((span) => span.text)
      .join(""),
    text: frame.spans.map((span) => span.text).join(""),
  };
}

function compactAppliedCommit(applied, target = TARGET) {
  const frame = applied.nativeFrame;
  const cellIndex = target.row * APP_FRAME_OCCLUSION_VIEWPORT.columns + target.column;
  const cell = frame?.cells[cellIndex];
  const cellStyle =
    cell === undefined ? undefined : frame.styles.find((style) => style.id === cell.styleId);
  const coversTarget = (rect) =>
    rect !== undefined &&
    rect.column <= target.column &&
    target.column < rect.column + rect.width &&
    rect.row <= target.row &&
    target.row < rect.row + rect.height;
  return {
    transaction: applied.transaction,
    sessionGeneration: applied.sessionGeneration,
    sceneRevision: applied.sceneRevision,
    rootEpoch: applied.rootEpoch,
    columns: applied.columns,
    rows: applied.rows,
    nativeFrame: frame
      ? {
          columns: frame.columns,
          rows: frame.rows,
          frameHash: frame.frameHash,
          cell: cell ?? null,
          cellBackground: cellStyle?.background ?? null,
          rowText: frame.spans
            .filter((span) => span.row === target.row)
            .toSorted((left, right) => left.column - right.column)
            .map((span) => span.text)
            .join(""),
          text: frame.spans.map((span) => span.text).join(""),
        }
      : null,
    geometry: {
      sceneRevision: applied.geometry?.witness.sceneRevision ?? null,
      overlayCoveringTarget: (applied.geometry?.placements ?? [])
        .filter(
          (placement) =>
            placement.isOverlay &&
            placement.visible &&
            coversTarget(placement.clippedRect ?? placement.rect),
        )
        .map((placement) => ({
          node: placement.node,
          rect: placement.rect,
          clippedRect: placement.clippedRect,
          zIndex: placement.zIndex,
          sourceOrder: placement.sourceOrder,
        })),
    },
    ansiSpansAtTarget: (applied.ansiSpans ?? [])
      .filter(
        (span) =>
          span.row === TARGET.row &&
          span.column <= TARGET.column &&
          TARGET.column < span.column + span.width,
      )
      .map((span) => ({ ...span })),
  };
}
