import { expectTypeOf, test } from "vitest";
import {
  RemoteTerminalSession,
  createRemoteTerminalSession,
  type RemoteTerminalSession as RemoteTerminalSessionInstance,
} from "../../src/host/index.ts";

declare const session: RemoteTerminalSessionInstance;
const factory: typeof createRemoteTerminalSession = createRemoteTerminalSession;
const instance: RemoteTerminalSessionInstance = session;
const constructor: typeof RemoteTerminalSession = RemoteTerminalSession;

void constructor;
void factory;
void instance;

test("the remote terminal session stays public", () => {
  expectTypeOf<true>().toEqualTypeOf<true>();
});
