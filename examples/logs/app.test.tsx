import assert from "node:assert/strict";
import test from "node:test";
import { render } from "@synthryn/sytui/testing";
import { LogViewer } from "./app.js";
import { sampleLines } from "./lines.js";

void test("log viewer filters ten thousand lines", async () => {
  const app = await render(<LogViewer lines={sampleLines(10_000)} />, {
    columns: 80,
    rows: 20,
    strictUtilities: true,
  });
  try {
    await app.screen.findByText(/#9999/u);
    await app.user.type("#4242");
    await app.screen.findByText("1 of 10000 lines");
    assert.match(app.frame(), /retry 2 of 5 after timeout #4242/u);
  } finally {
    await app.unmount();
  }
});

void test("log viewer filters by the level it shows", async () => {
  const app = await render(<LogViewer lines={sampleLines(100)} />, {
    columns: 80,
    rows: 20,
    strictUtilities: true,
  });
  try {
    await app.user.type("warn");
    await app.screen.findByText("18 of 100 lines");
  } finally {
    await app.unmount();
  }
});
