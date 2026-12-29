// `npx sytui dev examples/chat/main.tsx`
import { run } from "@synthryn/sytui";
import { Chat } from "./app.tsx";

await run(<Chat />).waitUntilExit();
