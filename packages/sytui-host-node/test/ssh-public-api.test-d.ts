import {
  RemoteTerminalSession,
  createRemoteTerminalSession,
  type RemoteTerminalSession as RemoteTerminalSessionInstance,
} from "../src/index.ts";

declare const session: RemoteTerminalSessionInstance;
const factory: typeof createRemoteTerminalSession = createRemoteTerminalSession;
const instance: RemoteTerminalSessionInstance = session;
const constructor: typeof RemoteTerminalSession = RemoteTerminalSession;

void constructor;
void factory;
void instance;
