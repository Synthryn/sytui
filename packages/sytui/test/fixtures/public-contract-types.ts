import { run, type RunOptions, type SytuiHandle, type SytuiRunReceipt } from "../../dist/index.js";
import type { ReactNode } from "react";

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
