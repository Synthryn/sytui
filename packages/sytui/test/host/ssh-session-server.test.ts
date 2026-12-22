import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

import type { RouteEvidence } from "../../src/spec/index.ts";

import {
  createSshSessionServer,
  type SshDuplexStream,
  type SshStreamWriteResult,
} from "../../src/host/index.ts";

class FakeChannel extends EventEmitter implements SshDuplexStream {
  readonly writes: Uint8Array[] = [];
  endCalls = 0;
  destroyCalls = 0;

  write(bytes: Uint8Array): SshStreamWriteResult {
    this.writes.push(bytes.slice());
    return true;
  }

  end(): void {
    this.endCalls += 1;
  }

  destroy(): void {
    this.destroyCalls += 1;
  }
}

function route(routeId: string, routeGeneration: string): RouteEvidence {
  return Object.freeze({
    routeId,
    routeGeneration,
    observedAt: "1",
    topology: Object.freeze([
      Object.freeze({
        kind: "ssh" as const,
        name: "fake-ssh",
        version: "0.1",
        configurationHash: null,
      }),
    ]),
  });
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function firstWrite(channel: FakeChannel): Uint8Array {
  return channel.writes[0] ?? new Uint8Array();
}

describe("SSH session-server contract", () => {
  it("rejects admission and removes the session when the server closes first", async () => {
    const channel = new FakeChannel();
    const server = createSshSessionServer();
    const admitting = server.accept({
      channelId: "closing",
      route: route("ssh-server-close", "1"),
      stream: channel,
    });
    const closing = server.close();
    await expect(admitting).rejects.toMatchObject({ code: "SYTUI_SSH_CLOSED" });
    await closing;
    expect(server.snapshot.activeSessions).toBe(0);
    expect(channel.listenerCount("data")).toBe(0);
    expect(channel.endCalls).toBe(0);
    expect(channel.destroyCalls).toBe(0);
  });

  it("admits sessions independently and forwards only terminal environment", async () => {
    const channelA = new FakeChannel();
    const channelB = new FakeChannel();
    const eventsA: string[] = [];
    const eventsB: string[] = [];
    const server = createSshSessionServer();
    const [sessionA, sessionB] = await Promise.all([
      server.accept({
        channelId: "a",
        route: route("ssh-a", "1"),
        stream: channelA,
        environment: {
          TERM: "xterm-256color",
          LANG: "en_US.UTF-8",
          HOME: "/should-not-forward",
          SECRET: "not-a-terminal-value",
        },
        onEvent: (event) => eventsA.push(event.type),
      }),
      server.accept({
        channelId: "b",
        route: route("ssh-b", "1"),
        channel: channelB,
        env: { TERM: "vt100" },
        onEvent: (event) => eventsB.push(event.type),
      }),
    ]);

    expect(sessionA.environment).toEqual({ LANG: "en_US.UTF-8", TERM: "xterm-256color" });
    expect(sessionB.environment).toEqual({ TERM: "vt100" });
    await Promise.all([
      sessionA.send({
        transactionId: "a-output",
        targetFrameId: "a-frame",
        bytes: new TextEncoder().encode("A"),
        completeFrame: true,
      }),
      sessionB.send({
        transactionId: "b-output",
        targetFrameId: "b-frame",
        bytes: new TextEncoder().encode("B"),
        completeFrame: true,
      }),
    ]);
    channelA.emit("data", new TextEncoder().encode("a-input"));
    channelB.emit("data", new TextEncoder().encode("b-input"));
    expect(text(firstWrite(channelA))).toBe("A");
    expect(text(firstWrite(channelB))).toBe("B");
    expect(eventsA).toEqual(["text"]);
    expect(eventsB).toEqual(["text"]);

    await server.close();
    expect(server.snapshot.activeSessions).toBe(0);
    expect([
      channelA.endCalls,
      channelA.destroyCalls,
      channelB.endCalls,
      channelB.destroyCalls,
    ]).toEqual([0, 0, 0, 0]);
  });

  it("rejects duplicate identities and admits a fresh identity after close", async () => {
    const server = createSshSessionServer({ maxSessions: 1 });
    const channel = new FakeChannel();
    const first = await server.accept({
      channelId: "same",
      route: route("ssh-same", "1"),
      stream: channel,
    });
    await expect(
      server.accept({
        channelId: "same",
        route: route("ssh-other", "1"),
        stream: new FakeChannel(),
      }),
    ).rejects.toMatchObject({ code: "SYTUI_SSH_SERVER_CHANNEL_IN_USE" });
    await first.close();
    const second = await server.accept({
      channelId: "same",
      route: route("ssh-same", "2"),
      stream: new FakeChannel(),
    });
    await second.close();
    await server.close();
  });

  it("removes a session before a caller disconnect callback settles", async () => {
    const server = createSshSessionServer();
    const session = await server.accept({
      channelId: "detached-callback",
      route: route("ssh-detached-callback", "1"),
      stream: new FakeChannel(),
      onDisconnect: () => new Promise<void>(() => undefined),
    });
    await session.close();
    expect(server.snapshot.activeSessions).toBe(0);
    await server.close();
  });

  it("allows a narrower environment allowlist but never a broader one", () => {
    expect(() => createSshSessionServer({ environmentAllowlist: ["PATH"] })).toThrow(
      /SYTUI_SSH_SERVER_INVALID_CHANNEL/u,
    );
    expect(() => createSshSessionServer({ environmentAllowlist: ["TERM"] })).not.toThrow();
  });
});
