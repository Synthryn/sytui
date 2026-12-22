import { expectTypeOf, test } from "vitest";
import { createSshRemoteSession, SshRemoteSession } from "../../src/host/index.ts";

test("the remote terminal session stays public", () => {
  expectTypeOf(createSshRemoteSession).returns.toEqualTypeOf<SshRemoteSession>();
  expectTypeOf(SshRemoteSession).instance.toHaveProperty("open");
});
