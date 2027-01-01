import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectTo, findApps, type ConsoleEndpoint } from "../../src/console/folder.ts";
import { fields, text } from "../../src/console/log-fields.ts";
import { fakeClock, pipePlace, socketOf, startApp } from "./start-support.ts";

// As in `folder-windows.test.ts`: what somebody changes between two looks at it.
describe.skipIf(process.platform === "win32")("pipes, played by Unix sockets, that change", () => {
  let place: ReturnType<typeof pipePlace>;
  const endpoints: ConsoleEndpoint[] = [];
  const servers: Server[] = [];

  beforeEach(() => {
    place = pipePlace(fakeClock());
  });
  afterEach(() => {
    for (const endpoint of endpoints.splice(0)) endpoint.close();
    for (const server of servers.splice(0)) server.close();
    place.remove();
  });

  async function start(): Promise<ConsoleEndpoint> {
    const endpoint = await startApp(place, process.pid, "orders", () => undefined);
    endpoints.push(endpoint);
    return endpoint;
  }

  const path = (): string => join(place.folder, `${process.pid}.json`);
  const root = (): string => dirname(dirname(place.folder));
  const body = (): Readonly<Record<string, unknown>> =>
    fields(JSON.parse(readFileSync(path(), "utf8")));

  it("are not gone to once the app closed its console after it was found", async () => {
    const endpoint = await start();
    const pipe = text(body()["pipe"]);
    expect(await findApps(place)).toHaveLength(1);
    endpoint.close();
    let connected = 0;
    const squatter = createServer((socket) => {
      connected += 1;
      socket.destroy();
    });
    servers.push(squatter);
    squatter.listen(socketOf(root(), pipe));
    await once(squatter, "listening");
    const { dialed } = place.windows;

    await expect(connectTo(place, process.pid, 2000)).rejects.toThrow("is gone");

    expect(place.windows.dialed).toBe(dialed);
    expect(connected).toBe(0);
  });

  it.each([
    ["pipe", `\\\\.\\pipe\\sytui-${"p".repeat(43)}`],
    ["secret", "s".repeat(43)],
    ["process", "1"],
  ])("are not gone to when the %s in the file is another one by now", async (name, value) => {
    await start();
    expect(await findApps(place)).toHaveLength(1);
    const { dialed } = place.windows;
    writeFileSync(path(), JSON.stringify({ ...body(), [name]: value }));

    await expect(connectTo(place, process.pid, 2000)).rejects.toThrow("is gone");

    expect(place.windows.dialed).toBe(dialed);
  });
});
