import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  TerminalInputDecoder,
  type InputInteractionArtifactSnapshot,
  type InputInteractionKeyHandler,
  type InputInteractionPasteHandler,
  type InputInteractionTextHandler,
  type InputEvent,
} from "../../src/host/index.ts";

const escape = String.fromCharCode(0x1b);

function required(value: InputEvent | undefined): InputEvent {
  if (value === undefined) throw new Error("parser did not emit an event");
  return value;
}

function inputArtifacts(): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: 2n,
    fullResync: true,
    nodes: [
      {
        id: 2n,
        parentId: null,
        role: "textbox",
        name: "prompt",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      },
    ],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: [2n],
    focusScopes: [{ id: "main", nodeIds: [2n] }],
    hitRegions: [],
    parents: [{ childId: 2n, parentId: null }],
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [
      {
        nodeId: 2n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

function host(options: {
  readonly onKey?: InputInteractionKeyHandler;
  readonly onPaste?: InputInteractionPasteHandler;
  readonly onText?: InputInteractionTextHandler;
}): InputInteractionHost {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  if (
    !dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }).ok
  ) {
    throw new Error("text input target did not register");
  }
  if (!focus.registerScope({ id: "main", nodeIds: [2n] }).ok) {
    throw new Error("text input focus scope did not register");
  }
  const interaction = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    ...options,
  });
  if (!interaction.replaceArtifacts(inputArtifacts()).ok) {
    throw new Error("text input artifacts did not publish");
  }
  if (!focus.focus(2n).ok) throw new Error("text input did not focus");
  return interaction;
}

function firstParsed(input: string): InputEvent {
  return required(new TerminalInputDecoder().feed(input, { atMs: 1 })[0]);
}

describe("input paste and associated text routing", () => {
  it("routes associated Kitty text once after its key event", () => {
    const keys: string[] = [];
    const texts: string[] = [];
    const key: InputInteractionKeyHandler = (event) => {
      keys.push(event.key);
      return false;
    };
    const text: InputInteractionTextHandler = (event) => {
      texts.push(event.text);
      return true;
    };
    const interaction = host({ onKey: key, onText: text });

    const event = firstParsed(`${escape}[97;1:1;101:769u`);
    expect(interaction.dispatch(event)).toMatchObject({
      ok: true,
      value: { route: "text", handled: true, targetId: 2n },
    });
    expect(keys).toEqual(["a"]);
    expect(texts).toEqual(["e\u0301"]);
  });

  it("routes bracketed paste once without key or text synthesis", () => {
    const keys: string[] = [];
    const texts: string[] = [];
    const pastes: string[] = [];
    const key: InputInteractionKeyHandler = (event) => {
      keys.push(event.key);
      return false;
    };
    const text: InputInteractionTextHandler = (event) => {
      texts.push(event.text);
      return false;
    };
    const paste: InputInteractionPasteHandler = (event) => {
      pastes.push(event.text);
      return true;
    };
    const interaction = host({ onKey: key, onText: text, onPaste: paste });

    const event = firstParsed(`${escape}[200~A\n👩‍💻e\u0301${escape}[201~`);
    expect(interaction.dispatch(event)).toMatchObject({
      ok: true,
      value: { route: "paste", handled: true, event: { type: "paste" } },
    });
    expect(pastes).toEqual(["A\n👩‍💻e\u0301"]);
    expect(keys).toEqual([]);
    expect(texts).toEqual([]);
  });

  it("dispatches mixed legacy text and associated key text exactly once", () => {
    const keys: string[] = [];
    const texts: string[] = [];
    const interaction = host({
      onKey: (event) => {
        keys.push(event.key);
        return false;
      },
      onText: (event) => {
        texts.push(event.text);
        return true;
      },
    });
    const events = new TerminalInputDecoder().feed(`legacy${escape}[97;1;101:769u`, { atMs: 1 });

    expect(events.map((event) => event.type)).toEqual(["text", "key"]);
    for (const event of events) {
      expect(interaction.dispatch(event)).toMatchObject({ ok: true });
    }
    expect(keys).toEqual(["a"]);
    expect(texts).toEqual(["legacy", "e\u0301"]);
    expect(texts.join("")).toBe("legacye\u0301");
  });
});
