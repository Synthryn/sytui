import { describe, expect, it } from "vitest";
import { NodeTerminalHostError } from "../../src/host/host-node-contracts.ts";
import { fixture, signalSecondWrite } from "./app-fixture.ts";
import { delaySecondWrite } from "./app-support.ts";

const issue = Object.freeze({
  stage: "handle" as const,
  outcome: "uncertain" as const,
  error: new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_UNCERTAIN"),
});

describe("a requested close that cannot be confirmed", () => {
  it("fails the run with what the close reports, not with the render it cut off", async () => {
    const drawing = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const { app, host } = fixture({
      onWriteStart: (write) => {
        signalSecondWrite(write, drawing.resolve);
      },
      writeDelay: (write) => delaySecondWrite(write, finish.promise),
    });
    const closeHost = host.close.bind(host);
    host.close = async () => ({ ...(await closeHost()), outcome: "uncertain", issues: [issue] });
    const running = app.run();
    await drawing.promise;
    const closing = app.close();
    finish.resolve();

    await expect(closing).resolves.toMatchObject({ outcome: "uncertain" });
    await expect(running).rejects.toBe(issue.error);
  });
});
