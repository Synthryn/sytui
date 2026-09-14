import process from "node:process";
import { createShowcaseApp } from "../dist/index.js";

const [overlay] = process.argv.slice(2);
const cases = {
  drawer: {
    closeAction: "showcase.drawer.close",
    state: "drawerOpen",
    expectedRole: "menu",
    expectedName: "nav",
    openAction: "showcase.drawer.open",
  },
  popover: {
    closeAction: "showcase.popover.close",
    state: "popoverOpen",
    expectedRole: "dialog",
    expectedName: "help popover",
    openAction: "showcase.popover.open",
  },
};
const testCase = cases[overlay];
if (testCase === undefined) throw new Error(`unknown showcase overlay: ${String(overlay)}`);

const showcase = createShowcaseApp();
try {
  const initial = await showcase.app.start();
  if (initial.state !== "active" || initial.frameId === null) {
    throw new Error("showcase PTY did not commit an active initial frame");
  }
  await emitAction(testCase.openAction);
  const openFrameId = showcase.app.snapshot.frameId;
  if (openFrameId === null || openFrameId === initial.frameId) {
    throw new Error("showcase overlay action did not commit a new frame");
  }
  assertOverlay(testCase);
  marker("open");
  const styleEnvironment = showcase.app.styleEnvironment;
  if (styleEnvironment.noColor || styleEnvironment.colorDepth === "monochrome") {
    throw new Error("showcase overlay PTY unexpectedly negotiated monochrome output");
  }
  marker(`style:${JSON.stringify(styleEnvironment)}`);

  await emitAction(testCase.closeAction);
  const closeFrameId = showcase.app.snapshot.frameId;
  if (closeFrameId === null || closeFrameId === openFrameId) {
    throw new Error("showcase overlay close did not commit a new frame");
  }
  const closedState = showcase.model.source.getSnapshot();
  if (closedState[testCase.state]) throw new Error("showcase overlay stayed open after close");
  assertClosed(testCase);
  marker("close");
} finally {
  await showcase.close();
  marker("done");
}

async function emitAction(commandId) {
  const action = showcase.model.actions[commandId];
  if (action === undefined) throw new Error(`missing showcase action ${commandId}`);
  await action({
    actionId: commandId,
    commandId,
    inputRoute: "programmatic",
    nodeId: "showcase-overlay-pty",
  });
  await showcase.app.whenIdle();
}

function assertOverlay(caseDefinition) {
  const artifacts = showcase.app.interaction.artifacts;
  if (artifacts === null) throw new Error("showcase overlay omitted interaction artifacts");
  const overlayNode = artifacts.accessibility.nodes.find(
    (node) =>
      node.role === caseDefinition.expectedRole && node.name === caseDefinition.expectedName,
  );
  if (overlayNode === undefined) {
    throw new Error(`showcase overlay is not accessible: ${caseDefinition.expectedName}`);
  }
  if (!artifacts.focusOrder.includes(BigInt(overlayNode.id))) {
    throw new Error(`showcase overlay is not focusable: ${caseDefinition.expectedName}`);
  }
  if (caseDefinition.state === "drawerOpen") {
    const modalScope = artifacts.focusScopes.find((scope) => scope.modal === true);
    const rootScope = artifacts.focusScopes.find((scope) => scope.id === "root");
    if (modalScope === undefined || rootScope?.inert !== true) {
      throw new Error("showcase drawer did not inert the underlay focus scope");
    }
    if (showcase.app.interaction.snapshot.focusedNodeId !== BigInt(overlayNode.id)) {
      throw new Error("showcase drawer did not move focus to the overlay");
    }
  } else if (artifacts.focusScopes.some((scope) => scope.modal === true)) {
    throw new Error("showcase popover unexpectedly made the underlay modal");
  }
}

function assertClosed(caseDefinition) {
  const artifacts = showcase.app.interaction.artifacts;
  if (artifacts === null) throw new Error("showcase close omitted interaction artifacts");
  if (
    artifacts.accessibility.nodes.some(
      (node) =>
        node.role === caseDefinition.expectedRole && node.name === caseDefinition.expectedName,
    )
  ) {
    throw new Error(
      `showcase overlay remained accessible after close: ${caseDefinition.expectedName}`,
    );
  }
  if (
    caseDefinition.state === "drawerOpen" &&
    artifacts.focusScopes.some((scope) => scope.modal === true)
  ) {
    throw new Error("showcase drawer left a modal focus scope after close");
  }
}

function marker(phase) {
  process.stdout.write(`\u001b]9;sytui-showcase-${phase}\u0007`);
}
