import { expectTypeOf, test } from "vitest";
import {
  SshRemoteSession,
  createSshRemoteSession,
  type SshRemoteSession as SshRemoteSessionInstance,
} from "../../src/host/index.ts";

declare const session: SshRemoteSessionInstance;
const factory: typeof createSshRemoteSession = createSshRemoteSession;
const instance: SshRemoteSessionInstance = session;
const constructor: typeof SshRemoteSession = SshRemoteSession;

void constructor;
void factory;
void instance;

test("the remote terminal session stays public", () => {
  expectTypeOf<true>().toEqualTypeOf<true>();
});
