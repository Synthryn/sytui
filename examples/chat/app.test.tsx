import assert from "node:assert/strict";
import test from "node:test";
import { render } from "@synthryn/sytui/testing";
import { Chat, type ReplySource } from "./app.js";

/** A reply source the test feeds by hand, so no timer decides what is on screen. */
function scripted() {
  let chunk: ((text: string) => void) | undefined;
  let done: (() => void) | undefined;
  let cancelled = 0;
  const source: ReplySource = (_prompt, onChunk, onDone) => {
    chunk = onChunk;
    done = onDone;
    return () => void (cancelled += 1);
  };
  return {
    source,
    chunk: (text: string) => chunk?.(text),
    done: () => done?.(),
    cancelled: () => cancelled,
  };
}

void test("chat sends with Enter, streams the reply and cancels one left running", async () => {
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
  assert.equal(bot.cancelled(), 1);
});
