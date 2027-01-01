import { openEndpoint } from "../../src/console/folder.ts";
import { PipePlace } from "../../src/console/folder-windows.ts";

// An app's endpoint in a process of its own, which a test kills or lets end.
const { FOLDER = "", MODE = "" } = process.env;

const endpoint = await openEndpoint(
  new PipePlace(FOLDER),
  {
    v: 1,
    type: "app",
    app: "child",
    pid: process.pid,
    folder: "C:\\child",
    command: "node child.js",
    started: new Date().toISOString(),
  },
  (viewer) => viewer.destroy(),
);
if (MODE === "stay") {
  setInterval(() => undefined, 1000);
  await endpoint.ready;
}
