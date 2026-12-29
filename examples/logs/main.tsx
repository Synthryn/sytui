// `npx sytui dev examples/logs/main.tsx`
import { run } from "@synthryn/sytui";
import { LogViewer, sampleLines } from "./app.tsx";

await run(<LogViewer lines={sampleLines(10_000)} />).waitUntilExit();
