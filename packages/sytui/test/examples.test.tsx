// The apps under examples/ are what people copy, so each one is driven as a user would.
import { describe, expect, it } from "vitest";
import { Chat, type ReplySource } from "../../../examples/chat/app.tsx";
import { LogViewer, sampleLines } from "../../../examples/logs/app.tsx";
import { type Settings, SettingsForm } from "../../../examples/settings/app.tsx";
import { render } from "../src/testing.ts";

interface Script {
  readonly source: ReplySource;
  readonly chunk: (text: string) => void;
  readonly done: () => void;
  readonly cancelled: () => number;
}

function scripted(): Script {
  let chunk: ((text: string) => void) | undefined;
  let done: (() => void) | undefined;
  let cancelled = 0;
  return {
    source: (_prompt, onChunk, onDone) => {
      chunk = onChunk;
      done = onDone;
      return () => void (cancelled += 1);
    },
    chunk: (text) => chunk?.(text),
    done: () => done?.(),
    cancelled: () => cancelled,
  };
}

describe("examples", () => {
  it("chat sends with Enter, streams the reply and cancels one left running", async () => {
    const bot = scripted();
    const app = await render(<Chat reply={bot.source} />, {
      columns: 60,
      rows: 20,
      strictUtilities: true,
    });
    try {
      await app.user.type("hello");
      await app.user.keyboard("{Enter}");
      await app.screen.findByText("answering");
      bot.chunk("first ");
      bot.chunk("second");
      await app.screen.findByText(/first second/u);
      bot.done();
      await app.screen.findByText("3 messages");
      await app.user.type("again");
      await app.user.press(app.getByRole("button", { name: "Send" }));
      await app.screen.findByText("answering");
    } finally {
      await app.unmount();
    }
    expect(bot.cancelled()).toBe(1);
  });

  it("log viewer filters ten thousand lines", async () => {
    const app = await render(<LogViewer lines={sampleLines(10_000)} />, {
      columns: 80,
      rows: 20,
      strictUtilities: true,
    });
    try {
      await app.screen.findByText(/#9999/u);
      await app.user.type("#4242");
      await app.screen.findByText("1 of 10000 lines");
      expect(app.frame()).toContain("retry 2 of 5 after timeout #4242");
    } finally {
      await app.unmount();
    }
  });

  it("settings form hands over what was entered", async () => {
    const saved: Settings[] = [];
    const app = await render(<SettingsForm onSave={(settings) => void saved.push(settings)} />, {
      columns: 60,
      rows: 20,
      strictUtilities: true,
    });
    try {
      await app.user.type("Ada");
      await app.user.press(app.getByRole("checkbox", { name: "Send notifications" }));
      await app.user.press(app.getByRole("button", { name: "Save" }));
      await app.screen.findByText("Saved for Ada");
      expect(saved).toEqual([{ name: "Ada", notify: false }]);
    } finally {
      await app.unmount();
    }
  });
});
