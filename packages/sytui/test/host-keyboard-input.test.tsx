import { createElement as h, useState, type ReactElement } from "react";
import type { DirectHandle } from "../src/react/index.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getFocused } from "../src/direct-focus.ts";
import { render, type RenderResult } from "../src/testing.ts";
import { TestInputStream } from "../src/testing-streams.ts";

type KeyEvent = { key: string; modifiers: readonly string[]; preventDefault(): void };

let mounted: RenderResult | null = null;
async function mount(element: ReactElement): Promise<RenderResult> {
  mounted = await render(element, { columns: 30, rows: 10 });
  return mounted;
}
/** Bytes as the terminal would send them, for keys `user.keyboard` cannot spell. */
function feedRaw(input: unknown, bytes: string): void {
  if (!(input instanceof TestInputStream)) throw new TypeError("no terminal input was fed yet");
  input.feed(bytes);
}

const focusedId = (): string | null => getFocused()?.id ?? null;

/** A keydown handler that cancels the default of the keys `when` accepts, then runs `then`. */
const preventWhen =
  (when: (key: string) => boolean, then?: () => void) =>
  (event: KeyEvent): void => {
    if (!when(event.key)) return;
    event.preventDefault();
    then?.();
  };

const focusStop =
  (handles: Map<string, DirectHandle>, log: string[]) =>
  (id: string, extra: Record<string, unknown> = {}): ReactElement =>
    h(
      "view",
      {
        id,
        focusable: true,
        ref: (node: DirectHandle | null) => {
          if (node !== null) handles.set(id, node);
        },
        onFocus: () => log.push(`focus:${id}`),
        onBlur: () => log.push(`blur:${id}`),
        ...extra,
      },
      h("text", null, id),
    );

function Box(): ReactElement {
  const [n, setN] = useState(0);
  return h(
    "view",
    {
      focusable: true,
      className: "h-3 w-10",
      style: { paddingLeft: n },
      onKeyDown: () => setN((v) => v + 1),
    },
    h("text", null, `n=${String(n)}`),
  );
}

const stops = (log: string[]): ReactElement =>
  h(
    "view",
    { className: "flex-col" },
    ...["a", "b", "c"].map((id) =>
      h(
        "view",
        {
          key: id,
          id,
          focusable: true,
          onPress: () => log.push(`press:${id}`),
          onKeyDown: (event: KeyEvent) =>
            log.push(
              `${event.modifiers.join("+")}${event.modifiers.length > 0 ? "+" : ""}${event.key}`,
            ),
        },
        h("text", null, id),
      ),
    ),
  );

describe("host keyboard input", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    vi.restoreAllMocks();
  });

  it("says on the event whether a key came from the numeric keypad", async () => {
    const seen: number[] = [];
    const feed = vi.spyOn(TestInputStream.prototype, "feed");
    const { user } = await mount(
      h("view", {
        focusable: true,
        className: "h-1 w-10",
        onKeyDown: (event: { location: number }) => seen.push(event.location),
      }),
    );
    await user.keyboard("{Tab}");
    seen.length = 0;
    // Keypad 1 and the main row's 1, in the Kitty keyboard protocol.
    feedRaw(feed.mock.contexts[0], "\x1b[57400u\x1b[49u");
    await vi.waitFor(() => expect(seen).toEqual([3, 0]));
  });

  it("routes a printable key through onKeyDown before press, and preventDefault cancels the press", async () => {
    const log: string[] = [];
    const state = { prevent: false };
    const { user } = await mount(
      h(
        "view",
        {
          id: "a",
          focusable: true,
          onPress: () => log.push("press"),
          onKeyDownCapture: (event: KeyEvent) => log.push(`capture:${event.key}`),
          onKeyDown: (event: KeyEvent) => {
            log.push(`down:${event.key}`);
            preventWhen(() => state.prevent)(event);
          },
        },
        h("text", null, "a"),
      ),
    );
    await user.keyboard("{Tab}{Space}");
    expect(log).toEqual(["capture:Tab", "down:Tab", "capture: ", "down: ", "press"]);
    log.length = 0;
    state.prevent = true;
    await user.keyboard("{Space}");
    expect(log).toEqual(["capture: ", "down: "]);
  });

  it("lets preventDefault drop single characters typed into an input", async () => {
    const { user, frame } = await mount(
      h(
        "view",
        null,
        h("input", {
          defaultValue: "",
          placeholder: "type",
          onKeyDown: preventWhen((key) => key === "x"),
        }),
      ),
    );
    await user.keyboard("{Tab}");
    await user.keyboard("axb");
    expect(frame()).toContain("ab");
    expect(frame()).not.toContain("x");
  });

  it("publishes onFocus of a node focused in a keydown handler that prevents default", async () => {
    const handles = new Map<string, DirectHandle>();
    const log: string[] = [];
    const stop = focusStop(handles, log);
    const { user } = await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("a", {
          onKeyDown: preventWhen(
            (key) => key === "ArrowDown",
            () => handles.get("b")?.focus(),
          ),
        }),
        stop("b"),
      ),
    );
    expect(focusedId()).toBe("a");
    log.length = 0;
    await user.keyboard("{ArrowDown}");
    expect(focusedId()).toBe("b");
    expect(log).toEqual(["blur:a", "focus:b"]);
  });

  it("renders edits of an uncontrolled input", async () => {
    const { user, frame } = await mount(h("view", null, h("input", { defaultValue: "ab" })));
    await user.keyboard("{Tab}");
    await user.keyboard("cd");
    expect(frame()).toContain("abcd");
  });

  it("survives inline style changing every commit with several keys in one chunk", async () => {
    const { user, frame } = await mount(h(Box));
    await user.keyboard("{Tab}");
    // The Tab keydown counts too.
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(frame()).toContain("n=4");
  });

  describe("user.keyboard", () => {
    it("moves focus back with {Shift+Tab} and {Shift>}{Tab}{/Shift}", async () => {
      const { user } = await mount(stops([]));
      await user.keyboard("{Tab}{Tab}");
      expect(focusedId()).toBe("b");
      await user.keyboard("{Shift+Tab}");
      expect(focusedId()).toBe("a");
      await user.keyboard("{Tab}{Shift>}{Tab}{/Shift}");
      expect(focusedId()).toBe("a");
    });

    it("keeps consecutive {Space} as separate presses", async () => {
      const log: string[] = [];
      const { user } = await mount(stops(log));
      expect(focusedId()).toBe("a");
      await user.keyboard("{Space}{Space}");
      expect(log).toEqual([" ", "press:a", " ", "press:a"]);
    });

    it("sends a lone {Escape} at once and never as Alt+key", async () => {
      const log: string[] = [];
      const { user } = await mount(stops(log));
      expect(focusedId()).toBe("a");
      await user.keyboard("{Escape}");
      expect(log).toEqual(["Escape"]);
      await user.keyboard("{Escape}{ArrowDown}{Escape}x");
      expect(log).toEqual(["Escape", "Escape", "ArrowDown", "Escape", "x"]);
    });
  });
});
