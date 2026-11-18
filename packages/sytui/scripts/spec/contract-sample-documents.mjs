export function capabilitySnapshot() {
  return {
    routeGeneration: "1",
    evidence: [
      {
        feature: "mouse",
        state: "observed",
        source: "route-observation",
        routeGeneration: "1",
        recognition: "confirmed",
        conflict: false,
      },
    ],
  };
}

function style() {
  return {
    layout: {
      direction: "column",
      width: { kind: "auto" },
      height: { kind: "auto" },
      gap: 0,
      padding: 0,
      overflow: "visible",
      overflowX: "visible",
      overflowY: "visible",
      scrollbarWidth: 0,
    },
    paint: { foreground: "text", background: "canvas", emphasis: [] },
    interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
  };
}

export function semantic(role, name, relationships = [], checked = null) {
  return {
    role,
    name,
    description: null,
    value: null,
    state: { checked, disabled: false, expanded: null, selected: false },
    relationships,
    live: "off",
    sensitive: false,
  };
}

export function sceneSnapshot() {
  return {
    spec: { contractId: "sytui.core", revision: "0.15" },
    sessionGeneration: "1",
    baseRevision: null,
    revision: "1",
    surfaces: [
      {
        id: "1",
        kind: "fullscreen",
        columns: 80,
        rows: 24,
        ownership: "entire-viewport",
      },
      { id: "2", kind: "virtual", columns: 40, rows: 10, ownership: "owned-region" },
    ],
    roots: [
      { surfaceId: "1", nodeId: "1" },
      { surfaceId: "2", nodeId: "5" },
    ],
    nodes: [
      {
        id: "1",
        kind: "View",
        children: ["2", "3"],
        props: { kind: "view", label: "main" },
        style: style(),
        semantics: semantic("application", "example application"),
        bindings: [],
        portalTarget: null,
      },
      {
        id: "2",
        kind: "Text",
        children: [],
        props: { kind: "text", text: "[x] Use cache", selectable: false },
        style: style(),
        semantics: semantic("checkbox", "Use cache", ["4"], true),
        bindings: [
          {
            actionId: "10",
            commandId: "cache.toggle",
            title: "toggle Use cache",
            disabled: false,
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
        portalTarget: null,
      },
      {
        id: "3",
        kind: "Portal",
        children: ["4"],
        props: { kind: "portal" },
        style: style(),
        semantics: null,
        bindings: [],
        portalTarget: "2",
      },
      {
        id: "4",
        kind: "Overlay",
        children: [],
        props: { kind: "overlay", layer: "modal" },
        style: style(),
        semantics: semantic("dialog", "Example dialog"),
        bindings: [],
        portalTarget: null,
      },
      {
        id: "5",
        kind: "View",
        children: [],
        props: { kind: "view", label: "overlay surface" },
        style: style(),
        semantics: semantic("region", "Overlay surface"),
        bindings: [],
        portalTarget: null,
      },
    ],
  };
}
