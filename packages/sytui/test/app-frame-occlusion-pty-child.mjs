import process from "node:process";

import { HitTester } from "@sytui/core";
import { lowerSemanticTreeWithMetadata } from "@sytui/jsx";
import { createNativeSession } from "@sytui/host-node";
import { createHostedApp } from "sytui/_internal/host";
import { nativeScreen } from "./pty-native-source.ts";
import {
  APP_FRAME_OCCLUSION_THEME,
  APP_FRAME_OCCLUSION_INITIAL_VIEWPORT,
  APP_FRAME_OCCLUSION_VIEWPORT,
  createConditionalBackgroundSource,
  createConditionalBackgroundRoot,
  createAppFrameOcclusionSource,
} from "./fixtures/app-frame-occlusion.ts";
import { testRender } from "@sytui/testing";

const OSC_PREFIX = "\u001b]9;sytui-app-frame-occlusion:";
const OSC_SUFFIX = "\u0007";
const MAX_FAILURE_SUMMARY_DEPTH = 8;
const MAX_FAILURE_SUMMARY_MEMBERS = 16;
const MAX_FAILURE_SUMMARY_NODES = 128;
// Only fixture-owned messages are safe to include in the parent's failure output.
class ProbeError extends Error {}
const probeKind = process.env.SYTUI_TEST_PROBE_KIND ?? "overlay";
const conditionalProbe = probeKind === "conditional-background";
const conditionalUtility = process.env.SYTUI_TEST_CONDITIONAL_UTILITY ?? "bg-default";
const startWide = process.env.SYTUI_TEST_START_WIDE === "1" && !conditionalProbe;
const initialViewport = startWide
  ? APP_FRAME_OCCLUSION_INITIAL_VIEWPORT
  : APP_FRAME_OCCLUSION_VIEWPORT;
const TARGET = Object.freeze(conditionalProbe ? { column: 7, row: 0 } : { column: 1, row: 11 });
const CELL_INDEX = TARGET.row * APP_FRAME_OCCLUSION_VIEWPORT.columns + TARGET.column;
const noColor = process.env.NO_COLOR === "1";
const cursorAuthority = process.env.SYTUI_TEST_CURSOR_AUTHORITY ?? "configured";
const source = conditionalProbe
  ? createConditionalBackgroundSource(conditionalUtility)
  : createAppFrameOcclusionSource();
const session = createNativeSession({ headless: false });
const navigationActivations = [];
const actions = conditionalProbe
  ? undefined
  : {
      "navigation.toggle": () => {
        source.updateState((state) => ({ ...state, drawerOpen: !state.drawerOpen }));
      },
      "navigation.close": () => {
        source.updateState((state) => ({ ...state, drawerOpen: false }));
      },
      overview: () => {
        navigationActivations.push("overview");
      },
      services: () => {
        navigationActivations.push("services");
      },
    };
let component;
let rejectedReceipt = null;
let beforeUpdateAppliedCommit = null;
let finalCloseEvidence = null;
let probeOperation = "app.start";
const environment = {
  dimensions: initialViewport,
  inputIsTTY: true,
  noColor,
  outputIsTTY: true,
  platform: process.platform,
  rawModeAvailable: true,
  route: "direct",
  term: process.env.TERM ?? "xterm-256color",
};
if (cursorAuthority === "configured") {
  environment.capabilities = { cursor: true, mouse: true, route: "direct" };
} else {
  // A declared route that does not name cursor authority. Native-owned output
  // only infers cursor controls when the host declares no route at all.
  environment.capabilities = { mouse: true, route: "direct" };
}
const app = createHostedApp({
  advanced: {
    environment: {
      ...environment,
    },
    mouseCapture: "capture",
    nativeSession: session,
  },
  element: nativeScreen(source),
  theme: APP_FRAME_OCCLUSION_THEME,
  render: { defaultViewport: initialViewport },
  ...(actions === undefined ? {} : { actions }),
});
const beforeStartRouteContext = publicRouteContext();

try {
  try {
    await app.start();
  } catch (cause) {
    const error = failureSummary(cause);
    if (cursorAuthority === "unknown" && summaryContainsCode(error, "SYTUI_APP_WRITE_FAILURE")) {
      rejectedReceipt = {
        stage: "rejected",
        error,
        appState: app.snapshot.state,
        nativeSessionDisposed: session.isDisposed(),
        appliedCommit: session.lastAppliedCommit?.() ?? null,
        routeContext: {
          beforeStart: beforeStartRouteContext,
          atFailure: publicRouteContext(),
        },
        sourceState: source.getSnapshot(),
      };
    } else {
      writeFailureReceipt("app.start", cause);
      throw cause;
    }
  }
  if (rejectedReceipt === null) {
    const appStyleEnvironment = app.styleEnvironment;
    const capabilitySnapshot = app.capabilities.snapshot;
    const nativeTerminalObservation = session.terminalObservation?.call(session) ?? null;
    const appInitial = appliedCommit(session);
    beforeUpdateAppliedCommit = compactAppliedCommit(appInitial, TARGET);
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
      isTTY: process.stdout.isTTY ?? false,
      noColor: process.env.NO_COLOR ?? null,
      rows: process.stdout.rows,
      term: process.env.TERM ?? null,
    };
    let conditionalPreflight;
    if (conditionalProbe) {
      const nextRevision = BigInt(appInitial.sceneRevision) + 1n;
      const preflight = lowerSemanticTreeWithMetadata(
        createConditionalBackgroundRoot(true, conditionalUtility),
        {
          baseRevision: BigInt(appInitial.sceneRevision),
          revision: nextRevision,
          sessionGeneration: BigInt(appInitial.sessionGeneration),
          theme: APP_FRAME_OCCLUSION_THEME,
          styleEnvironment: appStyleEnvironment,
          viewport: APP_FRAME_OCCLUSION_VIEWPORT,
        },
      );
      conditionalPreflight = preflight.ok
        ? { ok: true }
        : {
            ok: false,
            error: {
              code: preflight.error.code,
              expected: preflight.error.expected,
              path: preflight.error.path,
              received: preflight.error.received,
              remedy: preflight.error.remedy,
            },
          };
      if (noColor && !conditionalPreflight.ok) {
        throw new ProbeError("monochrome semantic preflight rejected the conditional background");
      }
      if (!noColor && conditionalPreflight.ok) {
        throw new ProbeError("public semantic preflight disagrees with the conditional profile");
      }
      source.updateState((state) => ({ ...state, open: true }));
      try {
        await app.whenIdle();
      } catch (cause) {
        if (
          !noColor &&
          !conditionalPreflight.ok &&
          cause instanceof Error &&
          cause.code === "SYTUI_APP_RENDER_FAILURE"
        ) {
          const applied = session.lastAppliedCommit?.() ?? null;
          rejectedReceipt = {
            stage: "rejected",
            operation: "app.whenIdle",
            probeKind,
            conditionalUtility,
            preflight: conditionalPreflight,
            error: failureSummary(cause),
            appSnapshot: app.snapshot,
            nativeDiagnostics: session.diagnostics?.call(session) ?? null,
            nativeSessionDisposed: session.isDisposed(),
            beforeUpdateAppliedCommit,
            appliedCommit:
              applied === null
                ? null
                : {
                    transaction: applied.transaction,
                    sceneRevision: applied.sceneRevision,
                    rootEpoch: applied.rootEpoch,
                  },
            sourceState: source.getSnapshot(),
          };
        } else {
          writeFailureReceipt("app.whenIdle", cause);
          throw cause;
        }
      }
      if (rejectedReceipt === null) {
        const receipt = {
          stage: "open",
          probeKind,
          conditionalUtility,
          preflight: conditionalPreflight,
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
      }
    } else {
      let appResized = appInitial;
      probeOperation = "resize";
      if (startWide) {
        process.stdout.write(
          `${OSC_PREFIX}${JSON.stringify({
            stage: "wide",
            viewport: initialViewport,
            appSnapshot: app.snapshot,
            artifactIdentity: compactArtifactIdentity(session.artifactIdentity),
            app: { initial: compactAppliedCommit(appInitial, TARGET) },
          })}${OSC_SUFFIX}`,
        );
        await waitForContinue();
        const resize = await app.interaction.dispatchAsync({
          type: "resize",
          routeGeneration: capabilitySnapshot.routeGeneration,
          columns: APP_FRAME_OCCLUSION_VIEWPORT.columns,
          rows: APP_FRAME_OCCLUSION_VIEWPORT.rows,
        });
        if (!resize.ok) throw new ProbeError("public AppShell resize interaction failed");
        await app.whenIdle();
        const resizedViewport = app.interaction.snapshot.viewport;
        if (
          resizedViewport?.columns !== APP_FRAME_OCCLUSION_VIEWPORT.columns ||
          resizedViewport.rows !== APP_FRAME_OCCLUSION_VIEWPORT.rows
        ) {
          throw new ProbeError("public AppShell resize did not commit the narrow viewport");
        }
        await app.invalidate();
        await app.whenIdle();
        appResized = appliedCommit(session);
        if (
          appResized.columns !== APP_FRAME_OCCLUSION_VIEWPORT.columns ||
          appResized.rows !== APP_FRAME_OCCLUSION_VIEWPORT.rows
        ) {
          throw new ProbeError("public AppShell resize did not publish a narrow native commit");
        }
      }
      component = testRender(source, {
        theme: APP_FRAME_OCCLUSION_THEME,
        viewport: APP_FRAME_OCCLUSION_VIEWPORT,
        styleEnvironment: appStyleEnvironment,
      });
      const componentInitial = component.output.frame;
      const componentAppliedInitial = component.output.native.applied;
      if (!startWide) throw new ProbeError("AppShell PTY probe did not start at 80x24");
      probeOperation = "keyboard drawer";
      const openSections = await focusAccessibilityTarget("button", "open sections");
      const openSectionsId = BigInt(openSections.id);
      await dispatchAppKey("Enter");
      if (!source.getSnapshot().drawerOpen) {
        throw new ProbeError("keyboard activation did not open the AppShell drawer");
      }
      const keyboardFocusTargets = [];
      const keyboardOverview = await focusAccessibilityTarget("button", "overview");
      keyboardFocusTargets.push({
        focusedNodeId: app.interaction.snapshot.focusedNodeId?.toString() ?? null,
        name: "overview",
        targetNodeId: keyboardOverview.id,
      });
      await dispatchAppKey("Enter");
      const keyboardServices = await focusAccessibilityTarget("button", "services");
      keyboardFocusTargets.push({
        focusedNodeId: app.interaction.snapshot.focusedNodeId?.toString() ?? null,
        name: "services",
        targetNodeId: keyboardServices.id,
      });
      await dispatchAppKey("Enter");
      const keyboardActivations = [...navigationActivations];
      await dispatchAppKey("Escape");
      const keyboardFocusRestored = app.interaction.snapshot.focusedNodeId === openSectionsId;
      const keyboardDrawerStillOpen = source.getSnapshot().drawerOpen;
      const keyboardFocusedNodeId = app.interaction.snapshot.focusedNodeId;
      const keyboardFocusedNode =
        keyboardFocusedNodeId === null
          ? undefined
          : app.interaction.artifacts?.accessibility.nodes.find(
              (node) => BigInt(node.id) === keyboardFocusedNodeId,
            );
      if (keyboardDrawerStillOpen || !keyboardFocusRestored) {
        throw new ProbeError(
          `keyboard drawer dismissal failed (open=${String(keyboardDrawerStillOpen)}, focused=${keyboardFocusedNode?.role ?? "unknown"}:${keyboardFocusedNode?.name ?? "unknown"}#${keyboardFocusedNodeId?.toString() ?? "null"}, trigger=${openSectionsId.toString()})`,
        );
      }

      probeOperation = "pointer drawer";
      await clickAccessibilityTarget("button", "open sections");
      if (!source.getSnapshot().drawerOpen) {
        throw new ProbeError("pointer activation did not open the AppShell drawer");
      }
      const pointerFocusTargets = [];
      const pointerOverview = await clickAccessibilityTarget("button", "overview");
      pointerFocusTargets.push({
        focusedNodeId: app.interaction.snapshot.focusedNodeId?.toString() ?? null,
        name: "overview",
        targetNodeId: pointerOverview.id,
      });
      const pointerServices = await clickAccessibilityTarget("button", "services");
      pointerFocusTargets.push({
        focusedNodeId: app.interaction.snapshot.focusedNodeId?.toString() ?? null,
        name: "services",
        targetNodeId: pointerServices.id,
      });
      const pointerActivations = navigationActivations.slice(keyboardActivations.length);
      const interactionEvidence = {
        keyboardActivations,
        keyboardFocusTargets,
        keyboardFocusRestored,
        openSectionsNodeId: openSectionsId.toString(),
        pointerActivations,
        pointerFocusTargets,
      };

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
        interactionEvidence,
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
          resized: compactAppliedCommit(appResized, TARGET),
          open: compactAppliedCommit(appliedCommit(session)),
        },
      };

      process.stdout.write(`${OSC_PREFIX}${JSON.stringify(receipt)}${OSC_SUFFIX}`);
      await waitForContinue();
      probeOperation = "pointer dismissal";
      await clickAccessibilityTarget("region", "close sections");
      const finalFocusRestored = app.interaction.snapshot.focusedNodeId === openSectionsId;
      if (source.getSnapshot().drawerOpen || !finalFocusRestored) {
        throw new ProbeError("pointer backdrop dismissal did not restore the open-sections focus");
      }
      finalCloseEvidence = {
        app: compactAppliedCommit(appliedCommit(session)),
        dismissal: "pointer-backdrop",
        focusRestored: finalFocusRestored,
        openSectionsNodeId: openSectionsId.toString(),
        state: source.getSnapshot(),
      };
    }
  }
} catch (cause) {
  writeFailureReceipt(probeOperation, cause);
  throw cause;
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
process.stdout.write(
  `${OSC_PREFIX}${JSON.stringify({ stage: "closed", ...finalCloseEvidence })}${OSC_SUFFIX}`,
);

function waitForContinue() {
  return new Promise((resolve) => {
    process.stdin.once("data", () => {
      process.stdin.pause();
      resolve();
    });
    process.stdin.resume();
  });
}

function accessibilityNode(role, name) {
  const node = app.interaction.artifacts?.accessibility.nodes.find(
    (candidate) => candidate.role === role && candidate.name === name,
  );
  if (node === undefined) throw new ProbeError(`missing public ${role} target: ${name}`);
  return node;
}

async function dispatchAppKey(key) {
  const result = await app.interaction.dispatchAsync({
    key,
    modifiers: [],
    routeGeneration: app.capabilities.snapshot.routeGeneration,
    type: "key",
  });
  if (!result.ok) throw new ProbeError(`public ${key} interaction failed`);
  await app.whenIdle();
  if (component !== undefined) {
    const idle = await component.idle();
    if (!idle.ok) throw new ProbeError(`component renderer did not settle: ${idle.error.code}`);
  }
  return result.value;
}

async function focusAccessibilityTarget(role, name) {
  const node = accessibilityNode(role, name);
  const targetId = BigInt(node.id);
  const maxTabs = (app.interaction.artifacts?.focusOrder.length ?? 0) + 1;
  for (
    let tabs = 0;
    tabs < maxTabs && app.interaction.snapshot.focusedNodeId !== targetId;
    tabs += 1
  ) {
    await dispatchAppKey("Tab");
  }
  if (app.interaction.snapshot.focusedNodeId !== targetId) {
    throw new ProbeError(`public keyboard focus did not reach ${name}`);
  }
  return node;
}

async function clickAccessibilityTarget(role, name) {
  const node = accessibilityNode(role, name);
  const targetId = BigInt(node.id);
  const regions = app.interaction.artifacts?.hitRegions;
  if (regions === undefined)
    throw new ProbeError(`public pointer geometry is unavailable: ${name}`);
  if (
    !regions.some(
      (region) =>
        region.targetId === targetId &&
        region.visible &&
        region.pointerEvents === "auto" &&
        region.disabled !== true,
    )
  ) {
    throw new ProbeError(`public pointer target has no visible enabled hit region: ${name}`);
  }
  const hitTester = new HitTester();
  const replaced = hitTester.replace(regions);
  if (!replaced.ok) throw new ProbeError(`public pointer hit map is invalid: ${name}`);
  const viewport = app.interaction.snapshot.viewport;
  if (viewport === null || viewport === undefined) {
    throw new ProbeError(`public pointer viewport is unavailable: ${name}`);
  }
  let point;
  for (let row = 0; row < viewport.rows && point === undefined; row += 1) {
    for (let column = 0; column < viewport.columns; column += 1) {
      const hit = hitTester.hitTest(column, row);
      if (!hit.ok) throw new ProbeError(`public pointer hit test failed: ${name}`);
      if (hit.value?.targetId === targetId) {
        point = { column, row };
        break;
      }
    }
  }
  if (point === undefined)
    throw new ProbeError(`public pointer target has no valid point: ${name}`);
  for (const action of ["press", "release"]) {
    const result = await app.interaction.dispatchAsync({
      action,
      button: "primary",
      column: point.column,
      delta: 0,
      modifiers: [],
      routeGeneration: app.capabilities.snapshot.routeGeneration,
      row: point.row,
      type: "mouse",
    });
    if (!result.ok) throw new ProbeError(`public pointer activation failed: ${name}`);
  }
  await app.whenIdle();
  if (component !== undefined) {
    const idle = await component.idle();
    if (!idle.ok) throw new ProbeError(`component renderer did not settle: ${idle.error.code}`);
  }
  return node;
}

function appliedCommit(nativeSession) {
  const applied = nativeSession.lastAppliedCommit?.();
  if (applied === undefined || applied === null) {
    throw new ProbeError("native app render did not publish an applied commit witness");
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
  const cellIndex = target.row * frame.columns + target.column;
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
  const cellIndex = frame === null ? -1 : target.row * frame.columns + target.column;
  const cell = frame?.cells[cellIndex];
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
          rowText: frame.spans
            .filter((span) => span.row === target.row)
            .toSorted((left, right) => left.column - right.column)
            .map((span) => span.text)
            .join(""),
          rowSpans: frame.spans
            .filter((span) => span.row === target.row)
            .toSorted((left, right) => left.column - right.column)
            .map((span) => ({ column: span.column, width: span.width, text: span.text })),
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

function failureSummary(value) {
  return summarizeFailure(value, 0, { remaining: MAX_FAILURE_SUMMARY_NODES }, new WeakSet());
}

function summarizeFailure(value, depth, budget, seen) {
  if (value === null || value === undefined) return null;
  if (value instanceof ProbeError) return { name: "ProbeError", message: value.message };
  if (budget.remaining <= 0 || depth >= MAX_FAILURE_SUMMARY_DEPTH) {
    return { truncated: true };
  }
  if (typeof value !== "object") return { type: typeof value };
  if (seen.has(value)) return { repeated: true };
  budget.remaining -= 1;
  seen.add(value);

  if (value instanceof AggregateError) {
    const members = ownData(value, "errors");
    const errors = Array.isArray(members) ? members : [];
    return {
      name: "AggregateError",
      message: "SyTUI operation failed",
      members: errors
        .slice(0, MAX_FAILURE_SUMMARY_MEMBERS)
        .map((member) => summarizeFailure(member, depth + 1, budget, seen)),
      omittedMembers: Math.max(0, errors.length - MAX_FAILURE_SUMMARY_MEMBERS),
    };
  }

  const redacted = ownData(value, "redacted") === true;
  const code = ownString(value, "code");
  const message = ownString(value, "message");
  const remedy = ownString(value, "remedy");
  return redacted && code !== null && message !== null && remedy !== null
    ? { code, message, name: "SytuiAppError", redacted: true, remedy }
    : { name: "Error", message: "internal failure" };
}

function summaryContainsCode(value, code) {
  if (value === null || typeof value !== "object") return false;
  if (value.code === code) return true;
  return (
    Array.isArray(value.members) &&
    value.members.some((member) => summaryContainsCode(member, code))
  );
}

function publicRouteContext() {
  const ledger = app.capabilities.snapshot;
  const observation = session.terminalObservation?.call(session) ?? null;
  return {
    declared: {
      route: environment.route,
      capabilities: environment.capabilities ?? null,
    },
    selected: {
      route: ledger.route,
      routeGeneration: ledger.routeGeneration,
      epoch: ledger.epoch,
      evidence: ledger.evidence.slice(0, MAX_FAILURE_SUMMARY_MEMBERS).map((item) => ({
        conflict: item.conflict,
        feature: item.feature,
        recognition: item.recognition,
        routeGeneration: item.routeGeneration,
        source: item.source,
        state: item.state,
      })),
    },
    nativeHostWitness:
      observation === null
        ? null
        : {
            route: observation.hostRoute,
            routeGeneration: observation.hostRouteGeneration,
            epoch: observation.hostRouteEpoch,
          },
  };
}

function ownData(value, key) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function ownString(value, key) {
  const result = ownData(value, key);
  return typeof result === "string" ? result : null;
}

function writeFailureReceipt(operation, cause) {
  const applied = session.lastAppliedCommit?.() ?? null;
  process.stdout.write(
    `${OSC_PREFIX}${JSON.stringify({
      stage: "failed",
      operation,
      probeKind,
      conditionalUtility,
      profile: {
        noColor,
        term: process.env.TERM ?? null,
        colorTerm: process.env.COLORTERM ?? null,
      },
      error: failureSummary(cause),
      interaction: {
        focusedNodeId: app.interaction.snapshot.focusedNodeId?.toString() ?? null,
        viewport: app.interaction.snapshot.viewport,
      },
      appSnapshot: app.snapshot,
      appLastError: failureSummary(app.lastError),
      routeContext: {
        beforeStart: beforeStartRouteContext,
        atFailure: publicRouteContext(),
      },
      nativeDiagnostics: session.diagnostics?.call(session) ?? null,
      nativeSessionDisposed: session.isDisposed(),
      beforeUpdateAppliedCommit,
      appliedCommit:
        applied === null
          ? null
          : {
              transaction: applied.transaction,
              sceneRevision: applied.sceneRevision,
              rootEpoch: applied.rootEpoch,
              columns: applied.columns,
              rows: applied.rows,
            },
      sourceState: source.getSnapshot(),
    })}${OSC_SUFFIX}`,
  );
}
