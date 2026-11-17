import { ACCESSIBILITY_REVISION, validateContractValue } from "../spec/index.ts";

import type {
  NativeAuthoritySnapshot,
  NativeEventObservation,
  NativeFocusSnapshot,
  NativeInputObservation,
  NativeSceneNodeSnapshot,
  NativeSceneSnapshot,
  NativeSemanticSnapshot,
  NativeStyleSnapshot,
} from "./native-public-types.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string {
  if (typeof value !== "string" || value.length > 65_536) {
    throw invalidArtifact(`the artifact returned an invalid ${label}`, artifactPath);
  }
  return value;
}

function nullableString(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string | null {
  if (value === null || value === undefined) return null;
  return requiredString(value, label, artifactPath, invalidArtifact);
}

function array(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): readonly unknown[] {
  if (!Array.isArray(value) || value.length > 65_536) {
    throw invalidArtifact(`the artifact returned an invalid ${label}`, artifactPath);
  }
  return value;
}

function bool(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): boolean {
  if (typeof value !== "boolean") {
    throw invalidArtifact(`the artifact returned an invalid ${label}`, artifactPath);
  }
  return value;
}

function stringArray(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): readonly string[] {
  return Object.freeze(
    array(value, label, artifactPath, invalidArtifact).map((entry) =>
      requiredString(entry, label + " entry", artifactPath, invalidArtifact),
    ),
  );
}

function scene(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeSceneSnapshot {
  if (!isRecord(value))
    throw invalidArtifact("the artifact returned no native scene", artifactPath);
  const nodes = array(value.nodes, "native scene nodes", artifactPath, invalidArtifact).map(
    (entry) => {
      if (!isRecord(entry))
        throw invalidArtifact("the artifact returned an invalid scene node", artifactPath);
      const node: NativeSceneNodeSnapshot = {
        id: requiredString(entry.id, "scene node ID", artifactPath, invalidArtifact),
        kind: requiredString(entry.kind, "scene node kind", artifactPath, invalidArtifact),
        children: stringArray(entry.children, "scene node children", artifactPath, invalidArtifact),
        ...(entry.text === null || entry.text === undefined
          ? {}
          : { text: requiredString(entry.text, "scene node text", artifactPath, invalidArtifact) }),
      };
      return Object.freeze(node);
    },
  );
  return Object.freeze({
    rootId: nullableString(
      value.root_id ?? value.rootId,
      "native scene root ID",
      artifactPath,
      invalidArtifact,
    ),
    nodes: Object.freeze(nodes),
  });
}

function style(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeStyleSnapshot {
  if (!isRecord(value))
    throw invalidArtifact("the artifact returned no native style", artifactPath);
  return Object.freeze({
    classes: stringArray(value.classes, "native style classes", artifactPath, invalidArtifact),
  });
}

function focus(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeFocusSnapshot {
  if (!isRecord(value))
    throw invalidArtifact("the artifact returned no native focus", artifactPath);
  return Object.freeze({
    focusedNodeId: nullableString(
      value.focused_node_id ?? value.focusedNodeId,
      "focused node ID",
      artifactPath,
      invalidArtifact,
    ),
    order: stringArray(value.order, "focus order", artifactPath, invalidArtifact),
    scope: requiredString(value.scope, "focus scope", artifactPath, invalidArtifact),
  });
}

function semantic(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeSemanticSnapshot {
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned no native semantic snapshot", artifactPath);
  }
  const nodes = array(value.nodes, "semantic nodes", artifactPath, invalidArtifact).map((entry) =>
    semanticNode(entry, artifactPath, invalidArtifact),
  );
  const textualProjection = array(
    value.textual_projection ?? value.textualProjection,
    "semantic textual projection",
    artifactPath,
    invalidArtifact,
  ).map((entry, index) => semanticProjection(entry, index, artifactPath, invalidArtifact));
  const liveUpdates = array(
    value.live_updates ?? value.liveUpdates,
    "semantic live updates",
    artifactPath,
    invalidArtifact,
  ).map((entry) => semanticLiveUpdate(entry, artifactPath, invalidArtifact));
  const contractId = requiredString(
    value.spec_contract_id ?? value.specContractId,
    "semantic contract ID",
    artifactPath,
    invalidArtifact,
  );
  const sourceRevision = requiredString(
    value.spec_revision ?? value.specRevision,
    "semantic contract revision",
    artifactPath,
    invalidArtifact,
  );
  if (contractId !== "accessibility" || sourceRevision !== ACCESSIBILITY_REVISION) {
    throw invalidArtifact(
      "the artifact returned an unsupported AccessibilitySnapshot contract revision",
      artifactPath,
    );
  }
  const snapshot = Object.freeze({
    spec: Object.freeze({ contractId, revision: ACCESSIBILITY_REVISION }),
    sessionGeneration: requiredString(
      value.session_generation ?? value.sessionGeneration,
      "semantic session generation",
      artifactPath,
      invalidArtifact,
    ),
    revision: requiredString(value.revision, "semantic revision", artifactPath, invalidArtifact),
    focusedNodeId: nullableString(
      value.focused_node_id ?? value.focusedNodeId,
      "semantic focused node ID",
      artifactPath,
      invalidArtifact,
    ),
    nodes: Object.freeze(nodes),
    textualProjection: Object.freeze(textualProjection),
    liveUpdates: Object.freeze(liveUpdates),
    fullResync: bool(
      value.full_resync ?? value.fullResync,
      "semantic full-resync flag",
      artifactPath,
      invalidArtifact,
    ),
  });
  const validation = validateContractValue("AccessibilitySnapshot", snapshot);
  if (!validation.ok || !isNativeSemanticSnapshot(snapshot)) {
    throw invalidArtifact(
      `the artifact returned an invalid AccessibilitySnapshot${
        validation.ok ? "" : `: ${validation.error.code}`
      }`,
      artifactPath,
    );
  }
  return snapshot;
}

function semanticNode(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value) || !isRecord(value.state)) {
    throw invalidArtifact("the artifact returned an invalid semantic node", artifactPath);
  }
  const state = value.state;
  return Object.freeze({
    actions: stringArray(value.actions, "semantic actions", artifactPath, invalidArtifact),
    bounds: value.bounds ?? null,
    description: nullableString(
      value.description,
      "semantic description",
      artifactPath,
      invalidArtifact,
    ),
    id: requiredString(value.id, "semantic node ID", artifactPath, invalidArtifact),
    name: requiredString(value.name, "semantic name", artifactPath, invalidArtifact),
    parentId: nullableString(
      value.parent_id ?? value.parentId,
      "semantic parent ID",
      artifactPath,
      invalidArtifact,
    ),
    redacted: bool(value.redacted, "semantic redaction flag", artifactPath, invalidArtifact),
    relationships: stringArray(
      value.relationships,
      "semantic relationships",
      artifactPath,
      invalidArtifact,
    ),
    role: requiredString(value.role, "semantic role", artifactPath, invalidArtifact),
    state: Object.freeze({
      checked: nullableBoolean(
        state.checked,
        "semantic checked state",
        artifactPath,
        invalidArtifact,
      ),
      disabled: bool(state.disabled, "semantic disabled state", artifactPath, invalidArtifact),
      expanded: nullableBoolean(
        state.expanded,
        "semantic expanded state",
        artifactPath,
        invalidArtifact,
      ),
      selected: bool(state.selected, "semantic selected state", artifactPath, invalidArtifact),
    }),
    textRange: semanticTextRange(
      value.text_range ?? value.textRange,
      artifactPath,
      invalidArtifact,
    ),
    value: nullableString(value.value, "semantic value", artifactPath, invalidArtifact),
  });
}

function semanticTextRange(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Readonly<{ readonly start: number; readonly end: number }> | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid semantic text range", artifactPath);
  }
  return Object.freeze({
    start: boundedInteger(value.start, "semantic text range start", artifactPath, invalidArtifact),
    end: boundedInteger(value.end, "semantic text range end", artifactPath, invalidArtifact),
  });
}

function semanticProjection(
  value: unknown,
  index: number,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid semantic projection", artifactPath);
  }
  return Object.freeze({
    nodeId: requiredString(
      value.node_id ?? value.nodeId,
      "semantic projection node ID",
      artifactPath,
      invalidArtifact,
    ),
    order: boundedInteger(
      value.order,
      `semantic projection order ${index}`,
      artifactPath,
      invalidArtifact,
    ),
    text: requiredString(value.text, "semantic projection text", artifactPath, invalidArtifact),
  });
}

function semanticLiveUpdate(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid semantic live update", artifactPath);
  }
  return Object.freeze({
    nodeId: requiredString(
      value.node_id ?? value.nodeId,
      "semantic live update node ID",
      artifactPath,
      invalidArtifact,
    ),
    politeness: requiredString(
      value.politeness,
      "semantic live update politeness",
      artifactPath,
      invalidArtifact,
    ),
    text: requiredString(value.text, "semantic live update text", artifactPath, invalidArtifact),
  });
}

function isNativeSemanticSnapshot(value: unknown): value is NativeSemanticSnapshot {
  return (
    isRecord(value) &&
    isRecord(value.spec) &&
    value.spec.contractId === "accessibility" &&
    value.spec.revision === ACCESSIBILITY_REVISION &&
    typeof value.sessionGeneration === "string" &&
    typeof value.revision === "string" &&
    (value.focusedNodeId === null || typeof value.focusedNodeId === "string") &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.textualProjection) &&
    Array.isArray(value.liveUpdates) &&
    typeof value.fullResync === "boolean"
  );
}

function boundedInteger(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidArtifact(`the artifact returned an invalid ${label}`, artifactPath);
  }
  return value;
}

function nullableBoolean(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): boolean | null {
  if (value === null || value === undefined) return null;
  return bool(value, label, artifactPath, invalidArtifact);
}

function input(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeInputObservation | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value))
    throw invalidArtifact("the artifact returned an invalid native input", artifactPath);
  return Object.freeze({
    callbackToken: nullableString(
      value.callback_token ?? value.callbackToken,
      "input callback token",
      artifactPath,
      invalidArtifact,
    ),
    commandId: requiredString(
      value.command_id ?? value.commandId,
      "input command ID",
      artifactPath,
      invalidArtifact,
    ),
    key: requiredString(value.key, "input key", artifactPath, invalidArtifact),
    modifiers: stringArray(value.modifiers, "input modifiers", artifactPath, invalidArtifact),
    outcome: requiredString(value.outcome, "input outcome", artifactPath, invalidArtifact),
    registration: nullableString(
      value.registration,
      "input callback registration",
      artifactPath,
      invalidArtifact,
    ),
    route: requiredString(value.route, "input route", artifactPath, invalidArtifact),
    sequence: requiredString(value.sequence, "input sequence", artifactPath, invalidArtifact),
    targetId: nullableString(
      value.target_id ?? value.targetId,
      "input target ID",
      artifactPath,
      invalidArtifact,
    ),
    targetGeneration: nullableString(
      value.target_generation ?? value.targetGeneration,
      "input target generation",
      artifactPath,
      invalidArtifact,
    ),
    sessionGeneration: requiredString(
      value.session_generation ?? value.sessionGeneration,
      "input session generation",
      artifactPath,
      invalidArtifact,
    ),
    sceneRevision: requiredString(
      value.scene_revision ?? value.sceneRevision,
      "input scene revision",
      artifactPath,
      invalidArtifact,
    ),
    rootEpoch: requiredString(
      value.root_epoch ?? value.rootEpoch,
      "input root epoch",
      artifactPath,
      invalidArtifact,
    ),
    routeGeneration: requiredString(
      value.route_generation ?? value.routeGeneration,
      "input route generation",
      artifactPath,
      invalidArtifact,
    ),
  });
}

function events(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): readonly NativeEventObservation[] {
  return Object.freeze(
    array(value, "native event observations", artifactPath, invalidArtifact).map((entry) => {
      if (!isRecord(entry))
        throw invalidArtifact("the artifact returned an invalid native event", artifactPath);
      const optional = (key: string): string | undefined =>
        entry[key] === null || entry[key] === undefined
          ? undefined
          : requiredString(entry[key], `native event ${key}`, artifactPath, invalidArtifact);
      const modifiers =
        entry.modifiers === null || entry.modifiers === undefined
          ? undefined
          : stringArray(entry.modifiers, "native event modifiers", artifactPath, invalidArtifact);
      const targetGeneration = optional("target_generation") ?? optional("targetGeneration");
      const callbackToken = optional("callback_token") ?? optional("callbackToken");
      return Object.freeze({
        ...(callbackToken === undefined ? {} : { callbackToken }),
        kind: requiredString(entry.kind, "native event kind", artifactPath, invalidArtifact),
        ...(optional("key") === undefined ? {} : { key: optional("key") }),
        ...(modifiers === undefined ? {} : { modifiers }),
        sequence: requiredString(
          entry.sequence,
          "native event sequence",
          artifactPath,
          invalidArtifact,
        ),
        ...((optional("target_id") ?? optional("targetId"))
          ? { targetId: optional("target_id") ?? optional("targetId") }
          : {}),
        ...((optional("action_id") ?? optional("actionId"))
          ? { actionId: optional("action_id") ?? optional("actionId") }
          : {}),
        ...((optional("command_id") ?? optional("commandId"))
          ? { commandId: optional("command_id") ?? optional("commandId") }
          : {}),
        ...((optional("input_route") ?? optional("inputRoute"))
          ? { inputRoute: optional("input_route") ?? optional("inputRoute") }
          : {}),
        ...(optional("outcome") ? { outcome: optional("outcome") } : {}),
        ...(optional("registration") === undefined
          ? {}
          : { registration: optional("registration") }),
        ...(targetGeneration === undefined ? {} : { targetGeneration }),
        sessionGeneration: requiredString(
          entry.session_generation ?? entry.sessionGeneration,
          "native event session generation",
          artifactPath,
          invalidArtifact,
        ),
        sceneRevision: requiredString(
          entry.scene_revision ?? entry.sceneRevision,
          "native event scene revision",
          artifactPath,
          invalidArtifact,
        ),
        rootEpoch: requiredString(
          entry.root_epoch ?? entry.rootEpoch,
          "native event root epoch",
          artifactPath,
          invalidArtifact,
        ),
        routeGeneration: requiredString(
          entry.route_generation ?? entry.routeGeneration,
          "native event route generation",
          artifactPath,
          invalidArtifact,
        ),
      });
    }),
  );
}

export function nativeAuthoritySnapshot(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeAuthoritySnapshot | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value))
    throw invalidArtifact(
      "the artifact returned an invalid native authority snapshot",
      artifactPath,
    );
  return Object.freeze({
    scene: scene(value.scene, artifactPath, invalidArtifact),
    style: style(value.style, artifactPath, invalidArtifact),
    focus: focus(value.focus, artifactPath, invalidArtifact),
    semanticSnapshot: semantic(
      value.semantic_snapshot ?? value.semanticSnapshot,
      artifactPath,
      invalidArtifact,
    ),
    input: input(value.input, artifactPath, invalidArtifact),
    events: events(value.events, artifactPath, invalidArtifact),
  });
}
