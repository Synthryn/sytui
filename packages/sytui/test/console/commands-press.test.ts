import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppConsole } from "../../src/console/port.ts";
import type { ElementRecord } from "../../src/console/schema.ts";
import { openAppConsole } from "../../src/console/start.ts";
import {
  command,
  element,
  fakeClock,
  fakePage,
  scratchPlace,
  type TestPlace,
} from "./start-support.ts";

/** The element at each column. */
const AT: readonly ElementRecord[] = ["label", "send", "gone"].map((id) =>
  element({ id: "label", tag: "span", text: "Send", pointer: { id } }),
);
const SEND = element({ id: "send", role: "button", name: "Send" });

describe.skipIf(process.platform === "win32")("sytui inspect --at", () => {
  let place: TestPlace;
  let app: AppConsole | null;
  const clock = fakeClock();

  beforeEach(async () => {
    place = scratchPlace();
    app = await openAppConsole("orders", {
      place,
      clock,
      page: fakePage({
        elements: ({ at, id }) =>
          at === null ? [SEND].filter((one) => one.id === id) : AT.slice(at.column, at.column + 1),
      }),
    });
  });
  afterEach(() => {
    app?.close();
    place.remove();
  });

  it.each([
    ["0,0", 'span "Send" (id label)'],
    ["1,0", 'button "Send" (id send)'],
    ["2,0", "id gone"],
  ])("says what a press at %s goes to: %s", async (at, receiver) => {
    const { exit, out } = await command(place, clock, "inspect", "--at", at);
    expect(exit).toBe(0);
    expect(out.trimEnd().split("\n").slice(2)).toEqual([`a press here goes to ${receiver}`]);
  });

  it("gives the id alone with --json", async () => {
    const { out } = await command(place, clock, "inspect", "--at", "1,0", "--json");
    expect(out.trimEnd().split("\n")).toHaveLength(2);
    expect(out).toContain('"pointer":{"id":"send"}');
  });
});
