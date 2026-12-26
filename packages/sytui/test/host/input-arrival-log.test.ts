import { describe, expect, it } from "vitest";

import { createInputArrivalLog } from "../../src/host/input-arrival-log.ts";

describe("input arrival log", () => {
  it("times a report by the read that carried it, however late it is routed", () => {
    const log = createInputArrivalLog();
    log.record(10, [{ start: 0, end: 10, arrivedAtMs: 100, sequenceStartArrival: 100n }]);
    const refused = log.record(10, [
      { start: 0, end: 10, arrivedAtMs: 200, sequenceStartArrival: 200n },
    ]);
    expect(log.at("4")).toBe(100);
    expect(log.at("14")).toBe(200);
    // A feed the parser refused did not advance its stream offset.
    refused();
    log.record(10, [{ start: 0, end: 10, arrivedAtMs: 300, sequenceStartArrival: 300n }]);
    expect(log.at("14")).toBe(300);
  });
});
