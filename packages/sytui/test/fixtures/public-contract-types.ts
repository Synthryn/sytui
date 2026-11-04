import { run, type RunOptions, type SytuiHandle, type SytuiRunReceipt } from "../../dist/index.js";
import type { ReactNode } from "react";
import { Button, Panel, Text } from "../../dist/ui.js";

const options: RunOptions = {};
const element: ReactNode = null;
const handle: SytuiHandle = run(element, options);
const exit: () => void = () => handle.exit();
const waitUntilExit: () => Promise<SytuiRunReceipt> = () => handle.waitUntilExit();
const rerender: (next: ReactNode) => void = (next) => handle.rerender(next);
void exit;
void waitUntilExit;
void rerender;

// @ts-expect-error The handle exposes no lifecycle beyond exit, waitUntilExit and rerender.
void handle.close;

Button({ label: "Open", commandId: "open" });
Panel({ label: "status", children: Text({ text: "ready" }) });

// @ts-expect-error Public component callables reject misspelled literal keys.
Button({ label: "Open", commmandId: "open" });

const typoButton = { label: "Open", commmandId: "open" };
// @ts-expect-error Public component callables reject unknown variable keys.
Button(typoButton);
