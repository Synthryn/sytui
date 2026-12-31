import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalSurface } from "../../src/components/index.ts";
import { eventually } from "../support/eventually.ts";
import { mount, unmountAll } from "./support.ts";

const surface = (script: string, extra: Record<string, unknown> = {}) =>
  h(TerminalSurface, { command: "sh", args: ["-c", script], columns: 40, rows: 6, ...extra });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const failingHandler = (): never => {
  throw new Error("from the handler");
};

describe("TerminalSurface running a child process", () => {
  afterEach(unmountAll);

  it("draws what the child prints, with its colours, and keeps it off the parent terminal", async () => {
    const view = await mount(surface("printf 'plain \\033[31mred\\033[0m'; read done"), {
      painted: true,
    });
    await eventually(() => expect(view.frame()).toContain("plain red"));
    expect(view.cell("red").foreground).not.toEqual(view.cell("plain").foreground);
  });

  it("forwards keys to the child while the surface has focus", async () => {
    const view = await mount(surface("read line; echo GOT=$line; read done"));
    await view.user.press(view.getByRole("region", { name: "terminal" }));
    await view.user.keyboard("abc{Enter}");
    await eventually(() => expect(view.frame()).toContain("GOT=abc"));
  });

  it("returns focus to the app on the escape chord and stops forwarding", async () => {
    const onEscape = vi.fn<() => void>();
    const view = await mount(
      surface("while read line; do echo GOT=$line; done", { escapeChord: "ctrl+g", onEscape }),
    );
    const region = view.getByRole("region", { name: "terminal" });
    await view.user.press(region);
    await view.user.keyboard("a{Enter}");
    await eventually(() => expect(view.frame()).toContain("GOT=a"));
    await view.user.keyboard("{Ctrl+g}");
    expect(onEscape).toHaveBeenCalledTimes(1);
    await view.user.keyboard("b{Enter}");
    await view.user.keyboard("c");
    // The child answers in order: once "d" is back, a forwarded "b" would be on screen too.
    await view.user.press(region);
    await view.user.keyboard("d{Enter}");
    await eventually(() => expect(view.frame()).toContain("GOT=d"));
    expect(view.frame()).not.toContain("GOT=b");
  });

  it("resizes the child terminal when the box changes", async () => {
    const script = "echo SIZE=$(stty size); read x; echo SIZE=$(stty size); read done";
    const view = await mount(surface(script));
    await eventually(() => expect(view.frame()).toContain("SIZE=6 40"));
    await view.rerender(surface(script, { columns: 50, rows: 8 }));
    await view.user.press(view.getByRole("region", { name: "terminal" }));
    await view.user.keyboard("{Enter}");
    await eventually(() => expect(view.frame()).toContain("SIZE=8 50"));
  });

  it("reports the exit once and keeps the final screen", async () => {
    const onExit = vi.fn<(exit: { code: number | null; signal: number | null }) => void>();
    const view = await mount(surface("echo bye; exit 3", { onExit }));
    // The exit is reported as the last screen is published, which is before it is painted.
    await eventually(() => {
      expect(onExit).toHaveBeenCalledTimes(1);
      expect(view.frame()).toContain("bye");
    });
    expect(onExit).toHaveBeenCalledWith({ code: 3, signal: null });
  });

  it("ends the whole process group on unmount: no descendant survives", async () => {
    const view = await mount(surface("(trap '' HUP; exec sleep 300) & echo GC=$!; wait"));
    let pid = 0;
    await eventually(() => {
      const found = /GC=(\d+)(?:\s|$)/u.exec(view.frame());
      expect(found).not.toBeNull();
      pid = Number(found?.[1]);
    });
    expect(alive(pid)).toBe(true);
    await view.unmount();
    await eventually(() => expect(alive(pid)).toBe(false));
  });

  it("pastes into the focused child, bracketed only when the child asked for it", async () => {
    const view = await mount(surface("printf '\\033[?2004hREADY'; cat -v", { rows: 4 }));
    await eventually(() => expect(view.frame()).toContain("READY"));
    await view.user.press(view.getByRole("region", { name: "terminal" }));
    await view.user.keyboard("\u001b[200~pasted\u001b[201~");
    await eventually(() => expect(view.frame()).toContain("^[[200~pasted^[[201~"));
  });

  it("pastes plain text into a child that did not ask for brackets", async () => {
    const view = await mount(surface("cat -v", { rows: 4 }));
    await view.user.press(view.getByRole("region", { name: "terminal" }));
    await view.user.keyboard("\u001b[200~pasted\u001b[201~");
    await eventually(() => expect(view.frame()).toContain("pasted"));
    expect(view.frame()).not.toContain("200~");
  });

  it("shows why a command that cannot start failed", async () => {
    const view = await mount(
      h(TerminalSurface, { command: "/nonexistent/sytui-no-such-command", columns: 40, rows: 3 }),
    );
    await eventually(() => expect(view.frame()).toMatch(/NotFound|No such|spawn/iu));
  });

  it("calls onError when the command cannot start", async () => {
    const onError = vi.fn<(message: string) => void>();
    await mount(
      h(TerminalSurface, { command: "/nonexistent/sytui-no-such-command", rows: 3, onError }),
    );
    await eventually(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0]?.[0]).toMatch(/NotFound|No such|spawn/iu);
  });

  it("reports the title, a bell and a clipboard write", async () => {
    const onTitle = vi.fn<(title: string) => void>();
    const onBell = vi.fn<() => void>();
    const onClipboardWrite = vi.fn<(text: string) => void>();
    const script =
      "printf '\\033]2;build\\007'; printf '\\007'; printf '\\033]52;c;aMOp\\007'; read done";
    await mount(surface(script, { onTitle, onBell, onClipboardWrite }));
    await eventually(() => {
      expect(onTitle).toHaveBeenLastCalledWith("build");
      expect(onBell).toHaveBeenCalledTimes(1);
      expect(onClipboardWrite).toHaveBeenCalledExactlyOnceWith("h\u00e9");
    });
  });

  it("hands what a handler throws to the app's onError and keeps running", async () => {
    const onError = vi.fn<(error: unknown) => void>();
    const script = "printf '\\033]2;build\\007'; printf '\\007'; echo READY; exit 0";
    const view = await mount(
      surface(script, {
        onTitle: failingHandler,
        onBell: failingHandler,
        onExit: failingHandler,
      }),
      {
        onError,
      },
    );
    await eventually(() => {
      expect(onError).toHaveBeenCalledTimes(3);
      expect(view.frame()).toContain("READY");
    });
  });

  it("hands what the pane's own onError throws to the app's onError and stays up", async () => {
    const onError = vi.fn<(error: unknown) => void>();
    const view = await mount(
      h(TerminalSurface, {
        command: "/nonexistent/sytui-no-such-command",
        columns: 40,
        rows: 3,
        onError: failingHandler,
      }),
      { onError },
    );
    await eventually(() => {
      expect(onError).toHaveBeenCalledOnce();
      expect(view.frame()).toMatch(/NotFound|No such|spawn/iu);
    });
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ message: "from the handler" });
  });

  it("scrolls the history with the wheel and returns to the prompt on typing", async () => {
    const script = "for n in 1 2 3 4 5 6 7 8 9; do echo row$n; done; cat";
    const view = await mount(surface(script, { rows: 4 }));
    await eventually(() => expect(view.frame()).toContain("row9"));
    expect(view.frame()).not.toContain("row4");
    const region = view.getByRole("region", { name: "terminal" });
    await view.user.scroll(region, -3);
    await eventually(() => expect(view.frame()).toContain("row4"));
    expect(view.frame()).not.toContain("row9");
    await view.user.press(region);
    await view.user.keyboard("x");
    await eventually(() => expect(view.frame()).toContain("row9"));
  });

  it("turns the wheel into arrow keys on the alternate screen", async () => {
    const script = "printf '\\033[?1049h'; echo READY; cat -v";
    const view = await mount(surface(script));
    await eventually(() => expect(view.frame()).toContain("READY"));
    await view.user.scroll(view.getByRole("region", { name: "terminal" }), 1);
    await eventually(() => expect(view.frame()).toContain("^[[B^[[B^[[B"));
  });

  it("sends Ctrl+C to the focused child", async () => {
    const script = "trap 'echo CAUGHT' INT; echo READY; while :; do read line; done";
    const view = await mount(surface(script));
    await eventually(() => expect(view.frame()).toContain("READY"));
    await view.user.press(view.getByRole("region", { name: "terminal" }));
    await view.user.keyboard("{Ctrl+c}");
    await eventually(() => expect(view.frame()).toContain("CAUGHT"));
  });
});
