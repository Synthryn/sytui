// `npx sytui dev examples/logs/main.tsx`
import { run } from "@synthryn/sytui";
import { LogViewer } from "./app.tsx";
import { sampleLines } from "./lines.ts";

await run(<LogViewer lines={sampleLines(10_000)} />).waitUntilExit();
