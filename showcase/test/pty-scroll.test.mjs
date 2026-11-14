import assert from "node:assert/strict";
import { test } from "node:test";
import { KITTY_ENV, kittyTerminal, launch, skip, wait } from "./pty-app.mjs";

/** The `i=…,p=…` pairs of every image command of one action in `bytes`. */
function placements(bytes, action) {
  return bytes
    .split("\u001b_G")
    .slice(1)
    .map((command) => command.split(/[;\\]/u)[0].replace("\u001b", ""))
    .filter((fields) => fields.split(",").includes(`a=${action}`))
    .map((fields) => {
      const image = /(?:^|,)i=(\d+)/.exec(fields)?.[1];
      const placement = /(?:^|,)p=(\d+)/.exec(fields)?.[1];
      return placement === undefined ? null : `${String(image)}/${placement}`;
    })
    .filter((pair) => pair !== null);
}

void test(
  "a wheel step moves the images that stay on screen instead of deleting and placing them anew",
  { timeout: 30_000, skip },
  async () => {
    const app = launch(KITTY_ENV, kittyTerminal());
    try {
      await wait(3000);
      const shown = new Set(placements(app.output, "p"));
      assert.ok(shown.size >= 10, `only ${String(shown.size)} images on the first screen`);
      const before = app.output.length;
      app.terminal.write("\u001b[<65;50;20M");
      await wait(900);
      const step = app.output.slice(before);
      const placed = placements(step, "p");
      const deleted = new Set(placements(step, "d"));
      const moved = placed.filter((pair) => shown.has(pair));
      assert.ok(placed.length >= 10, `the step placed only ${String(placed.length)} images`);
      assert.ok(
        moved.length * 2 >= placed.length,
        `${String(moved.length)} of ${String(placed.length)} placements kept their id`,
      );
      assert.deepEqual(
        moved.filter((pair) => deleted.has(pair)),
        [],
        "a placement was deleted and placed again under the same id",
      );
      assert.equal((await app.quit()).exitCode, 0);
    } finally {
      app.terminal.kill();
    }
  },
);
