import { run, type RunOptions, type SytuiHandle, type SytuiRunReceipt } from "../../dist/index.js";
import type { ReactNode } from "react";

const options: RunOptions = {};
const element: ReactNode = null;
const handle: SytuiHandle = run(element, options);
const exit: () => void = () => handle.exit();
const waitUntilExit: () => Promise<SytuiRunReceipt> = () => handle.waitUntilExit();
const whenIdle: () => Promise<void> = () => handle.whenIdle();
const rerender: (next: ReactNode) => void = (next) => handle.rerender(next);
void exit;
void waitUntilExit;
void whenIdle;
void rerender;

// The handle exposes no lifecycle beyond exit, waitUntilExit, whenIdle and rerender.
const handleHasNoClose: "close" extends keyof SytuiHandle ? never : true = true;
void handleHasNoClose;
