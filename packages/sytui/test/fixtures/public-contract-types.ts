import {
  createReactApp,
  runReactApp,
  type ReactAppOptions,
  type SytuiApp,
  type SytuiAppSnapshot,
  type SytuiCloseReport,
  type SytuiRunReceipt,
  type SytuiStepReceipt,
  type SytuiWriteReceipt,
} from "../../dist/index.js";
import { Button, Panel, Text } from "../../dist/ui.js";

const options: ReactAppOptions = { element: null };
const app: SytuiApp<null> = createReactApp(options);
const start: () => Promise<SytuiAppSnapshot> = () => app.start();
const step: () => Promise<SytuiStepReceipt> = () => app.step();
const run: () => Promise<SytuiRunReceipt> = () => app.run();
const close: () => Promise<SytuiCloseReport> = () => app.close();
const invalidate: () => Promise<SytuiWriteReceipt | null> = () => app.invalidate();
const runPublicApp: (appOptions: ReactAppOptions) => Promise<SytuiRunReceipt> = runReactApp;
void start;
void step;
void run;
void close;
void invalidate;
void runPublicApp;

Button({ label: "Open", commandId: "open" });
Panel({ label: "status", children: Text({ text: "ready" }) });

// @ts-expect-error Public component callables reject misspelled literal keys.
Button({ label: "Open", commmandId: "open" });

const typoButton = { label: "Open", commmandId: "open" };
// @ts-expect-error Public component callables reject unknown variable keys.
Button(typoButton);
