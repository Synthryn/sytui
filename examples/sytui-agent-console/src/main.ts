import { componentThemeCss } from "sytui";
import { runAgentConsole } from "./model.ts";

const app = runAgentConsole({ tailwind: { theme: componentThemeCss() } });
try {
  await app.handle.waitUntilExit();
} finally {
  app.model.dispose();
}
