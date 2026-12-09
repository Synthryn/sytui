import { describe, expect, it, vi } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";
import { FocusManager, type FocusScopeDefinition } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/index.ts";

function target(nodeId: bigint, overrides: Partial<InteractionTarget> = {}): InteractionTarget {
  return {
    nodeId,
    parentId: null,
    layer: "content",
    visible: true,
    pointerEvents: "none",
    focusable: true,
    disabled: false,
    ...overrides,
  };
}

function fixture(
  targets: readonly InteractionTarget[],
  scopes: readonly FocusScopeDefinition[],
): {
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly host: InputInteractionHost;
} {
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const result = {
    dispatcher,
    focus,
    host: new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher,
      focus,
      hitTester: new HitTester(),
    }),
  };
  expect(dispatcher.replaceTargets(targets)).toEqual({ ok: true, value: true });
  expect(focus.replaceScopes(scopes)).toEqual({ ok: true, value: true });
  return result;
}

function publishedFixture(
  targets: readonly InteractionTarget[],
  scopes: readonly FocusScopeDefinition[],
): {
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly host: InputInteractionHost;
} {
  const result = fixture(targets, scopes);
  expect(result.host.replaceArtifacts(artifacts(targets, scopes, 1n))).toEqual({
    ok: true,
    value: true,
  });
  return result;
}

function artifacts(
  targets: readonly InteractionTarget[],
  scopes: readonly FocusScopeDefinition[],
  revision: bigint,
): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return Object.freeze({
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: Object.freeze(
      targets
        .filter((candidate) => candidate.visible && candidate.focusable && !candidate.disabled)
        .map((candidate) => candidate.nodeId),
    ),
    focusScopes: scopes,
    hitRegions: [],
    parents: targets.map((candidate) => ({
      childId: candidate.nodeId,
      parentId: candidate.parentId,
    })),
    sceneRevision: revision.toString(10),
    sessionGeneration: "1",
    targets,
  });
}

const page = (gone: boolean): InteractionTarget[] => [
  target(3n),
  target(50n, { focusable: false }),
  target(51n, { parentId: 50n, focusable: false }),
  target(60n, { focusable: false }),
  target(61n, { parentId: 60n, focusable: false }),
  target(52n, { parentId: 51n, focusable: !gone, disabled: gone }),
  target(62n, { parentId: 61n }),
  target(63n, { parentId: 61n }),
];

const gridHandsFocusToThe = (left: boolean): InteractionTarget[] => [
  target(3n),
  target(20n, { focusable: false }),
  target(37n, { parentId: 20n, focusable: false }),
  target(38n, { parentId: 20n, focusable: false }),
  target(32n, { parentId: 37n }),
  target(34n, { parentId: 37n, focusable: !left, disabled: left }),
  target(41n, { parentId: 38n }),
  target(43n, { parentId: 38n }),
];

const gridHandsFocusToA = (left: boolean): InteractionTarget[] => [
  target(3n),
  target(20n, { focusable: false }),
  target(37n, { parentId: 20n, focusable: false }),
  target(38n, { parentId: 20n, focusable: false }),
  target(28n, { parentId: 37n, focusable: !left, disabled: left }),
  target(32n, { parentId: 37n }),
  target(34n, { parentId: 37n }),
  target(41n, { parentId: 38n }),
];

describe("SyTUI host focus conformance", () => {
  it("advances through the shared visible focus order after removal and disablement", () => {
    const { focus, host } = publishedFixture(
      [target(1n), target(2n), target(3n)],
      [{ id: "root", nodeIds: [1n, 2n, 3n] }],
    );
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(
      host.dispatch({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(focus.state.focusedNodeId).toBe(2n);

    expect(
      host.replaceArtifacts(
        artifacts([target(1n), target(3n)], [{ id: "root", nodeIds: [1n, 3n] }], 2n),
      ),
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(
      host.dispatch({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(focus.state.focusedNodeId).toBe(3n);

    expect(
      host.replaceArtifacts(
        artifacts(
          [target(1n), target(3n, { disabled: true })],
          [{ id: "root", nodeIds: [1n] }],
          3n,
        ),
      ),
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(
      host.dispatch({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(focus.state.focusedNodeId).toBe(1n);
  });

  it("retains roving focus when a composite replaces its focused stop", () => {
    const { focus, host } = publishedFixture(
      [target(5n), target(1n), target(7n)],
      [{ id: "root", nodeIds: [5n, 1n, 7n] }],
    );
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(
      host.replaceArtifacts(
        artifacts(
          [target(5n), target(1n, { focusable: false }), target(2n), target(7n)],
          [{ id: "root", nodeIds: [5n, 2n, 7n] }],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("hands focus to a neighbour in the same grid when the focused cell becomes disabled", () => {
    // One control before a gridHandsFocusToA of two rows; every enabled cell is a tab stop, as in a calendar.
    const { focus, host } = publishedFixture(gridHandsFocusToA(false), [
      { id: "root", nodeIds: [3n, 28n, 32n, 34n, 41n] },
    ]);
    expect(focus.focus(28n)).toEqual({ ok: true, value: 28n });

    // The month changed under the focused day: its cell now shows a day outside the month.
    expect(
      host.replaceArtifacts(
        artifacts(gridHandsFocusToA(true), [{ id: "root", nodeIds: [3n, 32n, 34n, 41n] }], 2n),
      ),
    ).toEqual({ ok: true, value: true });
    expect(focus.state.focusedNodeId).toBe(32n);
  });

  it("hands focus to the next row when the last cell of a row becomes disabled", () => {
    const { focus, host } = publishedFixture(gridHandsFocusToThe(false), [
      { id: "root", nodeIds: [3n, 32n, 34n, 41n, 43n] },
    ]);
    expect(focus.focus(34n)).toEqual({ ok: true, value: 34n });

    expect(
      host.replaceArtifacts(
        artifacts(gridHandsFocusToThe(true), [{ id: "root", nodeIds: [3n, 32n, 41n, 43n] }], 2n),
      ),
    ).toEqual({ ok: true, value: true });
    expect(focus.state.focusedNodeId).toBe(41n);
  });

  it("still falls back to the first control when the focused control leaves its group", () => {
    const { focus, host } = publishedFixture(page(false), [
      { id: "root", nodeIds: [3n, 52n, 62n, 63n] },
    ]);
    expect(focus.focus(52n)).toEqual({ ok: true, value: 52n });

    expect(
      host.replaceArtifacts(artifacts(page(true), [{ id: "root", nodeIds: [3n, 62n, 63n] }], 2n)),
    ).toEqual({ ok: true, value: true });
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("clears focus when a modal publication selects a hidden scope node", () => {
    const { focus, host } = publishedFixture([target(1n)], [{ id: "root", nodeIds: [1n] }]);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(
      host.replaceArtifacts(
        artifacts(
          [target(1n), target(10n, { visible: false })],
          [
            { id: "root", nodeIds: [1n] },
            { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
          ],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(focus.state).toMatchObject({
      activeScopeId: "dialog",
      focusedNodeId: null,
      modalScopeIds: ["dialog"],
    });
  });

  it("restores the previously focused root invoker after modal publication", () => {
    const targets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const initialScopes = [
      { id: "toolbar", nodeIds: [1n, 2n], parentId: "root" },
      { id: "root", nodeIds: [1n, 2n] },
    ];
    const { focus, host } = publishedFixture(targets, initialScopes);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(
      host.replaceArtifacts(
        artifacts(
          targets,
          [
            { id: "toolbar", nodeIds: [2n], parentId: "root" },
            { id: "root", nodeIds: [1n, 2n] },
            { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
          ],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(focus.state.focusedNodeId).toBe(10n);
    expect(
      host.dispatch({ type: "key", key: "Escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(focus.state).toMatchObject({
      activeScopeId: "root",
      focusedNodeId: 1n,
      modalScopeIds: [],
    });
  });

  it("does not restore a root invoker hidden by the new publication", () => {
    const initialTargets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const initialScopes = [
      { id: "toolbar", nodeIds: [1n, 2n], parentId: "root" },
      { id: "root", nodeIds: [1n, 2n] },
    ];
    const { focus, host } = publishedFixture(initialTargets, initialScopes);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(
      host.replaceArtifacts(
        artifacts(
          [target(1n, { visible: false }), ...initialTargets.slice(1)],
          [
            { id: "toolbar", nodeIds: [2n], parentId: "root" },
            { id: "root", nodeIds: [1n, 2n] },
            { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
          ],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(
      host.dispatch({ type: "key", key: "Escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("keeps the valid invoker restored when publication removes the modal", () => {
    const targets = [target(2n), target(1n), target(10n, { layer: "modal" })];
    const root = { id: "root", nodeIds: [1n, 2n] };
    const { focus, host } = publishedFixture(targets, [root]);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(
      host.replaceArtifacts(
        artifacts(
          targets,
          [root, { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" }],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });

    expect(host.replaceArtifacts(artifacts(targets.slice(0, 2), [root], 3n))).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
  });

  it("prefers an explicit modal invoker to the previously focused node", () => {
    const targets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const initialScopes = [
      { id: "toolbar", nodeIds: [1n, 2n], parentId: "root" },
      { id: "root", nodeIds: [1n, 2n] },
    ];
    const { focus, host } = publishedFixture(targets, initialScopes);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(
      host.replaceArtifacts(
        artifacts(
          targets,
          [
            { id: "toolbar", nodeIds: [2n], parentId: "root" },
            { id: "root", nodeIds: [1n, 2n] },
            { id: "dialog", nodeIds: [10n], modal: true, parentId: "root", invokerId: 2n },
          ],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(
      host.dispatch({ type: "key", key: "Escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("falls back to the parent scope when the prior invoker was removed", () => {
    const initialTargets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const initialScopes = [
      { id: "toolbar", nodeIds: [1n, 2n], parentId: "root" },
      { id: "root", nodeIds: [1n, 2n] },
    ];
    const { focus, host } = publishedFixture(initialTargets, initialScopes);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(
      host.replaceArtifacts(
        artifacts(
          initialTargets.slice(1),
          [
            { id: "toolbar", nodeIds: [2n], parentId: "root" },
            { id: "root", nodeIds: [2n] },
            { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
          ],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(
      host.dispatch({ type: "key", key: "Escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("restores nested modal focus across complete publications", () => {
    const targets = [
      target(2n),
      target(1n),
      target(10n, { layer: "modal" }),
      target(11n, { layer: "modal" }),
      target(20n, { layer: "modal" }),
    ];
    const root = { id: "root", nodeIds: [1n, 2n] };
    const rootAndLower = [
      root,
      { id: "lower", nodeIds: [10n, 11n], modal: true, parentId: "root" },
    ];
    const { focus, host } = publishedFixture(targets, [root]);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(host.replaceArtifacts(artifacts(targets, rootAndLower, 2n))).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.focus(11n)).toEqual({ ok: true, value: 11n });

    expect(
      host.replaceArtifacts(
        artifacts(
          targets,
          [...rootAndLower, { id: "upper", nodeIds: [20n], modal: true, parentId: "lower" }],
          3n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(host.replaceArtifacts(artifacts(targets.slice(0, 4), rootAndLower, 4n))).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state).toMatchObject({ focusedNodeId: 11n, modalScopeIds: ["lower"] });
    expect(host.replaceArtifacts(artifacts(targets.slice(0, 2), [root], 5n))).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state).toMatchObject({ focusedNodeId: 1n, modalScopeIds: [] });
  });

  it("restores the invoker through keyboard dismissal without escaping a modal trap", () => {
    const { focus, host } = fixture(
      [target(1n), target(2n), target(10n), target(11n)],
      [
        { id: "root", nodeIds: [1n, 2n] },
        { id: "dialog", nodeIds: [10n, 11n], modal: true, parentId: "root", invokerId: 2n },
      ],
    );
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 2n });
    expect(focus.focus(11n)).toEqual({ ok: true, value: 11n });
    expect(
      host.dispatch({ type: "key", key: "Escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true, command: null },
    });
    expect(focus.state).toMatchObject({
      activeScopeId: "root",
      focusedNodeId: 2n,
      modalScopeIds: [],
    });
  });

  it("rejects host focus evidence for hidden or disabled targets without mutating focus", () => {
    const { dispatcher, focus, host } = fixture([target(1n)], [{ id: "root", nodeIds: [1n] }]);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(dispatcher.replaceTargets([target(1n, { visible: false })])).toEqual({
      ok: true,
      value: true,
    });
    expect(host.focusNode(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid", operation: "interaction.focus.set" },
    });
    expect(focus.state.focusedNodeId).toBe(1n);

    expect(dispatcher.replaceTargets([target(1n, { disabled: true })])).toEqual({
      ok: true,
      value: true,
    });
    expect(host.focusNode(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid", operation: "interaction.focus.set" },
    });
    expect(focus.state.focusedNodeId).toBe(1n);
  });
});

function rootScope(nodeIds: readonly bigint[]): FocusScopeDefinition[] {
  return [{ id: "root", nodeIds }];
}

/** A host with nothing published yet, as an app has at startup. */
function intentFixture(defaultFocusTarget: () => bigint | null): {
  readonly focus: FocusManager;
  readonly host: InputInteractionHost;
} {
  const focus = new FocusManager();
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus,
    hitTester: new HitTester(),
    defaultFocusTarget,
  });
  return { focus, host };
}

const dialogScope = (nodeIds: bigint[]): FocusScopeDefinition => ({
  id: "dialog",
  nodeIds,
  modal: true,
  parentId: "root",
});

describe("application focus intent", () => {
  const quit = target(1n);
  const approve = target(2n);
  const composer = target(3n);

  it("focuses the default target at first publication instead of the first in order", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 1n))).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("returns to the default target when the focused control leaves", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(
      host.replaceArtifacts(artifacts([quit, approve], rootScope([1n, 2n]), 1n)),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 2n)),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("keeps deliberate focus that is still valid", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 1n)),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 2n)),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
  });

  it("falls back to the first eligible target when the default is absent", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(
      host.replaceArtifacts(artifacts([quit, approve], rootScope([1n, 2n]), 1n)),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
  });

  it("moves fallback focus to the default when the default appears later", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(host.replaceArtifacts(artifacts([quit], rootScope([1n]), 1n))).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 2n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("keeps focus the user moved after a fallback when the default appears", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(
      host.replaceArtifacts(artifacts([quit, approve], rootScope([1n, 2n]), 1n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(
      host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 2n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("applies a publication focus request once, then normal rules resume", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 1n)),
    ).toMatchObject({
      ok: true,
    });
    host.requestFocusOnPublication(1n);
    expect(focus.state.focusedNodeId).toBe(3n);
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 2n)),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);

    expect(focus.focus(3n)).toEqual({ ok: true, value: 3n });
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 3n)),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("drops a request when the user moved focus after it was made", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(
      host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 1n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(3n);
    host.requestFocusOnPublication(1n);
    // The user tabs to another control before the publication commits.
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(
      host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 2n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
    // The stale request is consumed, not kept for a later publication.
    expect(
      host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 3n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("keeps a request for a control behind a modal from stealing focus out of the dialog", () => {
    const targets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const { focus, host } = publishedFixture(targets, [{ id: "root", nodeIds: [1n, 2n] }]);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    host.requestFocusOnPublication(2n);
    expect(
      host.replaceArtifacts(
        artifacts(
          targets,
          [
            { id: "root", nodeIds: [1n, 2n] },
            { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
          ],
          2n,
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(focus.state.focusedNodeId).toBe(10n);
  });

  it("honours a request made while a modal closes once the publication without it lands", () => {
    const targets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const root = { id: "root", nodeIds: [1n, 2n] };
    const dialog = { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" };
    const { focus, host } = publishedFixture(targets, [root]);
    expect(host.replaceArtifacts(artifacts(targets, [root, dialog], 2n))).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(10n);
    host.requestFocusOnPublication(2n);
    // A publication already in flight still shows the modal: it cannot honour the request.
    expect(host.replaceArtifacts(artifacts(targets, [root, dialog], 3n))).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(10n);
    expect(host.replaceArtifacts(artifacts([target(1n), target(2n)], [root], 4n))).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("keeps a barred request across a publication that re-seats focus inside the modal", () => {
    const targets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const root = { id: "root", nodeIds: [1n, 2n] };
    const dialog = { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" };
    const replaced = [target(1n), target(2n), target(11n, { layer: "modal" })];
    const { focus, host } = publishedFixture(targets, [root]);
    expect(host.replaceArtifacts(artifacts(targets, [root, dialog], 2n))).toMatchObject({
      ok: true,
    });
    host.requestFocusOnPublication(2n);
    // The dialog's focused control is rebuilt under a new node: the publication re-seats focus.
    expect(
      host.replaceArtifacts(artifacts(replaced, [root, { ...dialog, nodeIds: [11n] }], 3n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(11n);
    expect(host.replaceArtifacts(artifacts([target(1n), target(2n)], [root], 4n))).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("drops a barred request after a few publications that never close the modal", () => {
    const targets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const root = { id: "root", nodeIds: [1n, 2n] };
    const dialog = { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" };
    const { focus, host } = publishedFixture(targets, [root]);
    expect(host.replaceArtifacts(artifacts(targets, [root, dialog], 2n))).toMatchObject({
      ok: true,
    });
    host.requestFocusOnPublication(2n);
    for (let revision = 3n; revision < 20n; revision += 1n) {
      expect(host.replaceArtifacts(artifacts(targets, [root, dialog], revision))).toMatchObject({
        ok: true,
      });
    }
    expect(host.replaceArtifacts(artifacts([target(1n), target(2n)], [root], 20n))).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).not.toBe(2n);
  });

  it("keeps the unchanged-frame shortcut while a barred request is pending", () => {
    const targets = [target(1n), target(2n), target(10n, { layer: "modal" })];
    const root = { id: "root", nodeIds: [1n, 2n] };
    const dialog = { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" };
    const { focus, host } = publishedFixture(targets, [root]);
    expect(host.replaceArtifacts(artifacts(targets, [root, dialog], 2n))).toMatchObject({
      ok: true,
    });
    host.requestFocusOnPublication(2n);
    const held = artifacts(targets, [root, dialog], 3n);
    expect(host.replaceArtifacts(held)).toMatchObject({ ok: true });
    const replaceScopes = vi.spyOn(focus, "replaceScopes");
    expect(
      host.replaceArtifacts({
        ...held,
        sceneRevision: "4",
        unchanged: "3",
        accessibility: { ...held.accessibility, revision: "4" },
      }),
    ).toMatchObject({ ok: true });
    expect(replaceScopes).not.toHaveBeenCalled();
  });

  it("does not revive a barred request when the default target moved focus", () => {
    const { focus, host } = intentFixture(() => 11n);
    const root = { id: "root", nodeIds: [1n, 2n] };
    const base = [target(1n), target(2n)];
    const modal = (id: bigint): InteractionTarget => target(id, { layer: "modal" });
    expect(host.replaceArtifacts(artifacts(base, [root], 1n))).toMatchObject({ ok: true });
    expect(
      host.replaceArtifacts(artifacts([...base, modal(10n)], [root, dialogScope([10n])], 2n)),
    ).toMatchObject({ ok: true });
    // The focused control is rebuilt: a generic fallback seats focus on its replacement.
    expect(
      host.replaceArtifacts(artifacts([...base, modal(12n)], [root, dialogScope([12n])], 3n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(12n);
    host.requestFocusOnPublication(2n);
    // The default target appears: it takes focus from the fallback, which is not a re-seat.
    expect(
      host.replaceArtifacts(
        artifacts([...base, modal(12n), modal(11n)], [root, dialogScope([12n, 11n])], 4n),
      ),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(11n);
    expect(host.replaceArtifacts(artifacts(base, [root], 5n))).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).not.toBe(2n);
  });

  it("drops a request whose target is not eligible in the next publication", () => {
    const { focus, host } = intentFixture(() => 3n);
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 1n)),
    ).toMatchObject({
      ok: true,
    });
    host.requestFocusOnPublication(2n);
    expect(
      host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 2n)),
    ).toMatchObject({
      ok: true,
    });
    expect(
      host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 3n)),
    ).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(3n);
  });
  describe("focus reveal", () => {
    it("is owed once per focus move, to the focused node only", () => {
      const { focus, host } = intentFixture(() => 3n);
      expect(
        host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 1n)),
      ).toMatchObject({ ok: true });
      expect(host.takeFocusReveal(null)).toBe(false);
      expect(host.takeFocusReveal(1n)).toBe(true);
      expect(host.takeFocusReveal(1n)).toBe(false);
      // A later user scroll is not undone: the same focus is never revealed again.
      expect(host.takeFocusReveal(1n)).toBe(false);
      expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
      expect(host.takeFocusReveal(2n)).toBe(true);
      expect(host.takeFocusReveal(2n)).toBe(false);
    });

    it("is not owed for focus re-seated after the focused node went away", () => {
      const { focus, host } = intentFixture(() => 3n);
      expect(
        host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 1n)),
      ).toMatchObject({ ok: true });
      expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
      expect(host.takeFocusReveal(2n)).toBe(true);
      expect(
        host.replaceArtifacts(artifacts([quit, composer], rootScope([1n, 3n]), 2n)),
      ).toMatchObject({ ok: true });
      const seated = focus.state.focusedNodeId;
      expect(seated).not.toBe(2n);
      expect(host.takeFocusReveal(seated)).toBe(false);
    });

    it("is owed again when focus returns to an earlier node", () => {
      const { focus, host } = intentFixture(() => 3n);
      expect(
        host.replaceArtifacts(artifacts([quit, approve, composer], rootScope([1n, 2n, 3n]), 1n)),
      ).toMatchObject({ ok: true });
      expect(host.takeFocusReveal(1n)).toBe(true);
      expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
      expect(host.takeFocusReveal(2n)).toBe(true);
      expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
      expect(host.takeFocusReveal(1n)).toBe(true);
    });
  });
});
