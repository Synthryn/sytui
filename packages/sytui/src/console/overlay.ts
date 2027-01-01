import { logEvent } from "../core/logging.ts";
import type { ResolvedProfile } from "../profile/index.ts";
import { instanceOfHandle, type DirectInstance } from "../react/index.ts";
import { AppFrames } from "./overlay-frame.ts";
import { overlayInput } from "./overlay-input.ts";
import { OverlayStore } from "./overlay-store.ts";
import { overlayElement, panelLayout, type OwnRoot } from "./overlay-view.ts";
import { quietly } from "./log.ts";
import type { ConsoleAppView } from "./port.ts";
import type { PageSource } from "./sources.ts";

export interface PageWithOverlay {
  /** The page without the overlay: what a viewer reads never has it. */
  readonly page: PageSource;
  /** The profile that draws the overlay beside the app and asks it for each input first. */
  profile(profile: ResolvedProfile): ResolvedProfile;
}

const keepIn =
  (roots: Set<DirectInstance>): OwnRoot =>
  (handle) => {
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    if (instance !== undefined) roots.add(instance);
  };

/**
 * The element inspector for people, toggled with `shift+f12`. It is a part of the app's React tree
 * and its frames, so whatever reads the page is given the page without it.
 */
export function withOverlay(source: PageSource): PageWithOverlay {
  let view: ConsoleAppView | null = null;
  let isBroken = false;
  const store = new OverlayStore(() => source.surface());
  const marks = new Set<DirectInstance>();
  const panels = new Set<DirectInstance>();
  const known = new Set<bigint>();

  function owns(node: bigint): boolean {
    if (known.has(node)) return true;
    if (panels.size === 0 && marks.size === 0) return false;
    let at = view?.direct.elementOf(node) ?? null;
    while (at !== null && !panels.has(at) && !marks.has(at)) at = at.parent;
    if (at === null) return false;
    known.add(node);
    return true;
  }

  const frames = new AppFrames({
    owns: (node) => owns(BigInt(node)),
    hides: (node) => {
      const instance = view?.direct.elementOf(BigInt(node)) ?? null;
      return instance !== null && panels.has(instance);
    },
  });

  function fail(): void {
    if (isBroken) return;
    isBroken = true;
    store.close();
    quietly(() => void logEvent("warn", "sytui.console.failed", { error: "overlay" }));
  }

  /** Runs in the app's own work, so a fault closes the overlay and goes no further. */
  function guarded(work: () => void): void {
    try {
      work();
    } catch {
      fail();
    }
  }

  const input = overlayInput({
    isOpen: () => store.snapshot() !== null,
    open: () =>
      guarded(() => {
        if (isBroken) return;
        frames.keep();
        store.open();
      }),
    close: () => store.close(),
    step: (to) => guarded(() => store.step(to)),
    point: (column, row) => guarded(() => store.point(column, row)),
    scroll: (by) =>
      guarded(() => {
        const shown = store.snapshot();
        if (shown === null) return;
        const { room, most } = panelLayout(shown);
        store.scroll(by === "page" ? room : by === "page back" ? -room : by, most);
      }),
  });
  const element = overlayElement(store, { mark: keepIn(marks), panel: keepIn(panels) }, fail);
  return {
    page: {
      attach: (attached) => {
        view = attached;
        store.attach(attached);
        source.attach(attached);
      },
      started: (app) => {
        store.started(app);
        source.started(app);
      },
      committed: (commit) => {
        const own = frames.of(commit);
        source.committed(own);
        store.committed(own, fail);
        // Nodes never repeat, and none of those of a closed overlay comes back.
        if (own === commit && store.snapshot() === null) {
          marks.clear();
          panels.clear();
          known.clear();
        }
      },
      surface: () => source.surface(),
      elements: (query) => source.elements(query),
      screen: (query) => source.screen(query),
      maskedValues: () => source.maskedValues(),
      keepMasked: () => source.keepMasked(),
      dropMasked: () => source.dropMasked(),
    },
    profile: (profile) => ({ ...profile, inspector: { element, input, owns } }),
  };
}
