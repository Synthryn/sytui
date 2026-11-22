import { describe, expect, it } from "vitest";
import type { NativeInputRecord } from "../src/host/index.ts";
import { createDirectEvents } from "../src/direct-events.ts";
import type { TerminalReplyRecord } from "../src/react/index.ts";
import { createFixture } from "./direct-events-helpers.ts";

const reply = (command: string, payload: string): NativeInputRecord => ({
  sequence: "1",
  routeGeneration: "native-1",
  event: { type: "reply", kind: "osc", command, payload, routeGeneration: "native-1" },
  target: null,
});

describe("terminal replies in the direct events", () => {
  it("offers each reply to the app and consumes the ones it claims", () => {
    const offered: TerminalReplyRecord[] = [];
    const events = createDirectEvents({
      graph: createFixture().graph,
      onReply: (record) => {
        offered.push(record);
        return record.command === "5522";
      },
    });
    expect(events.preRouteRecord(reply("5522", "type=read:status=OK"))).toBe(true);
    expect(events.preRouteRecord(reply("11", "rgb:0000/0000/0000"))).toBe(false);
    expect(offered.map((record) => record.command)).toEqual(["5522", "11"]);
  });

  it("leaves a reply to the host when the app listens to none", () => {
    const events = createDirectEvents({ graph: createFixture().graph });
    expect(events.preRouteRecord(reply("5522", "type=read:status=OK"))).toBe(false);
  });
});
