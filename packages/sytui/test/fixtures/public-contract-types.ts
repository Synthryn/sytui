import {
  createApp,
  createAppSource,
  runApp,
  type SytuiApp,
  type SytuiAppOptions,
  type SytuiAppSnapshot,
  type SytuiCloseReport,
  type SytuiRunReceipt,
  type SytuiStepReceipt,
  type SytuiWriteReceipt,
} from "../../dist/index.js";
import { Button, Panel, Text } from "../../dist/ui.js";
import type { UIElement } from "../../dist/public-types.js";

type CallableState = (() => string) & { readonly value: string };

const initialState = Object.assign(() => "ready", { value: "ready" });
const source = createAppSource<CallableState>({
  initialState,
  render: (state): UIElement => Panel({ children: Text({ text: state.value }) }),
});
source.setState(Object.assign(() => "next", { value: "next" }));
source.updateState((state) => Object.assign(() => state(), { value: state.value }));

const options: SytuiAppOptions<CallableState> = { source };
const app: SytuiApp<CallableState> = createApp(options);
const start: () => Promise<SytuiAppSnapshot> = () => app.start();
const step: () => Promise<SytuiStepReceipt> = () => app.step();
const run: () => Promise<SytuiRunReceipt> = () => app.run();
const close: () => Promise<SytuiCloseReport> = () => app.close();
const invalidate: () => Promise<SytuiWriteReceipt | null> = () => app.invalidate();
const runPublicApp: (appOptions: SytuiAppOptions<CallableState>) => Promise<SytuiRunReceipt> =
  runApp;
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
