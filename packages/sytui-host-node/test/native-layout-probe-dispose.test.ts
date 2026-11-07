import { createElement } from "@sytui/jsx";
import { describe, expect, it, vi } from "vitest";

import type * as NativeLoader from "../src/native-loader.ts";
import { NativeLayoutProbe } from "../src/native-layout-probe.ts";

// The loader is mocked below; the real artifact still owns the message the worker raises.
const { loadNativeBinding } = await vi.importActual<typeof NativeLoader>("../src/native-loader.ts");
const INCOMPLETE = `SYTUI_NAPI_INTERNAL: ${loadNativeBinding().messages.incompleteDisposal}`;

interface FakeSession {
  calls: number;
  disposed: boolean;
  dispose(): void;
}

const sessions: FakeSession[] = [];
let plan: Array<(session: FakeSession) => void> = [];

vi.mock("../src/native-loader.ts", () => ({
  createNativeSession: (): FakeSession => {
    const behavior = plan.shift() ?? (() => undefined);
    const session: FakeSession = {
      calls: 0,
      disposed: false,
      dispose() {
        session.calls += 1;
        behavior(session);
        session.disposed = true;
      },
    };
    sessions.push(session);
    return session;
  },
}));

function failFirst(times: number, message = INCOMPLETE): (session: FakeSession) => void {
  return (session) => {
    if (session.calls <= times) throw new Error(message);
  };
}

/** Creates both lanes: the probe allocates a lane's session before it touches the tree. */
function probeWithLanes(behaviors: Array<(session: FakeSession) => void>): NativeLayoutProbe {
  sessions.length = 0;
  plan = [...behaviors];
  const probe = new NativeLayoutProbe();
  for (const role of ["content", "box"] as const) {
    try {
      probe.measure(createElement("text", { text: "x" }), [], { columns: 10, rows: 2 }, {}, role);
    } catch {
      // The fake session cannot commit; the lane already exists.
    }
  }
  expect(sessions).toHaveLength(2);
  return probe;
}

describe("NativeLayoutProbe.dispose", () => {
  it("retries a session that reports an incomplete shutdown", () => {
    const probe = probeWithLanes([failFirst(3)]);
    expect(() => probe.dispose()).not.toThrow();
    expect(sessions.map((session) => session.disposed)).toEqual([true, true]);
    expect(sessions[0]?.calls).toBe(4);
  });

  it("disposes the other lanes when one lane fails permanently, then throws", () => {
    const probe = probeWithLanes([failFirst(1, "lane failed")]);
    expect(() => probe.dispose()).toThrow("lane failed");
    expect(sessions[0]?.calls).toBe(1);
    expect(sessions[1]?.disposed).toBe(true);
    // The failed lane stays registered, so a later dispose retries it; the disposed lane is not repeated.
    expect(() => probe.dispose()).not.toThrow();
    expect(sessions[0]?.calls).toBe(2);
    expect(sessions[0]?.disposed).toBe(true);
    expect(sessions[1]?.calls).toBe(1);
    expect(() => probe.dispose()).not.toThrow();
    expect(sessions[0]?.calls).toBe(2);
  });
});
