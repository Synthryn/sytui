import { keyOf, keyOfRecord, type NativeKey } from "../direct-event-records.ts";
import { tabDirection } from "../direct-key-strokes.ts";
import type { AppInspector } from "../profile/index.ts";
import type { Step } from "./overlay-store.ts";

/** What a person does with the overlay. */
export interface OverlayActions {
  readonly isOpen: () => boolean;
  readonly open: () => void;
  readonly close: () => void;
  readonly step: (to: Step) => void;
  readonly point: (column: number, row: number) => void;
  readonly scroll: (lines: number | "page" | "page back") => void;
}

interface Pointer {
  readonly id: number;
  readonly phase: "cancel" | "move" | "press" | "release" | "wheel";
  readonly button: string;
  readonly column: number;
  readonly row: number;
  /** Rows the wheel turned, positive downward. */
  readonly turned: number;
}

const STEPS: Readonly<Record<string, Step>> = {
  up: "parent",
  down: "child",
  left: "before",
  right: "after",
};

const isToggle = ({ key, modifiers }: NativeKey): boolean =>
  key.toLowerCase() === "f12" &&
  modifiers.includes("shift") &&
  !modifiers.some(
    (name) => name === "ctrl" || name === "alt" || name === "meta" || name === "super",
  );

/**
 * Takes `shift+f12` always, and every key, text and pointer report while the overlay is open. The
 * app gets the end of what began with it, and never the end of what began with the overlay.
 */
export function overlayInput(actions: OverlayActions): AppInspector["input"] {
  /** What is held down, by who got the press. */
  const held = { app: new Set<string>(), overlay: new Set<string>() };

  function begins(name: string, taken: boolean): boolean {
    held[taken ? "overlay" : "app"].add(name);
    held[taken ? "app" : "overlay"].delete(name);
    return taken;
  }

  function ends(name: string): boolean {
    if (held.app.delete(name)) return false;
    return held.overlay.delete(name) || actions.isOpen();
  }

  const pointerDown = (): boolean => [...held.app].some((name) => name.startsWith("pointer "));

  function takeKey(key: NativeKey): boolean {
    const name = key.key.toLowerCase();
    if (key.phase === "release") return ends(name);
    const open = actions.isOpen();
    if (key.phase === "repeat") {
      // Whoever got the press keeps the key, also where the overlay opened or closed meanwhile.
      if (held.app.has(name)) return open;
      if (held.overlay.has(name) && !open) return true;
    }
    if (isToggle(key)) {
      // Opened in the middle of a drag, the app would never hear how it ended.
      if (key.phase === "press" && !pointerDown()) {
        if (open) actions.close();
        else actions.open();
      }
      return begins(name, true);
    }
    if (!open) return begins(name, false);
    act(key, name.replace(/^arrow/u, ""));
    return begins(name, true);
  }

  function act(key: NativeKey, name: string): void {
    const tab = tabDirection(key);
    const step = STEPS[name];
    if (tab !== null) actions.step(tab === "forward" ? "next" : "previous");
    else if (key.modifiers.length > 0) return;
    else if (step !== undefined) actions.step(step);
    else if (name === "escape") actions.close();
    else if (name === "pagedown") actions.scroll("page");
    else if (name === "pageup") actions.scroll("page back");
  }

  function takePointer({ id, phase, button, column, row, turned }: Pointer): boolean {
    const name = `pointer ${id}`;
    if (phase === "release" || phase === "cancel") return ends(name);
    // No button is down: the terminal lost the release.
    if (phase === "move" && button === "none") held.app.delete(name);
    const open = actions.isOpen();
    if (phase === "press") begins(name, open);
    if (!open) return held.overlay.has(name);
    if (phase === "wheel") actions.scroll(Math.sign(turned));
    else actions.point(column, row);
    return true;
  }

  return {
    preRouteEvent: (event) => {
      if (event.kind === "pointer") {
        return takePointer({ ...event, id: Number(event.pointer), turned: event.deltaRow });
      }
      const key = keyOf(event);
      return key !== null && takeKey(key);
    },
    preRouteRecord: ({ event }) => {
      if (event.type === "mouse") {
        const { action: phase, button, pointerId: id = 0, delta: turned } = event;
        return takePointer({ id, phase, button, column: event.column, row: event.row, turned });
      }
      // No key of its own: what is typed on a plain terminal, pasted, or too long to be pasted.
      if (event.type === "text" || event.type === "paste" || event.type === "error") {
        return actions.isOpen();
      }
      const key = keyOfRecord(event);
      return key !== null && takeKey(key);
    },
    preRouteKey: (event) => {
      const key = keyOfRecord(event);
      return key !== null && takeKey(key);
    },
  };
}
