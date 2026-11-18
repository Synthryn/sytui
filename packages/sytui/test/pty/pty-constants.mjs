import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const PTY_ROOT = fileURLToPath(new URL(".", import.meta.url));
export const DEMO = join(PTY_ROOT, "program.mjs");
export const DRAG_APP = join(PTY_ROOT, "drag-app.mjs");
export const PHYSICAL_RESIZE_APP = join(PTY_ROOT, "physical-resize-app.mjs");
export const DRAG_PUBLIC_CONSUMER = process.env.SYTUI_TEST_PTY_PUBLIC_CONSUMER ?? "";
export const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
export const ALT_SCREEN_SETUP = "\u001b[?1049h";
export const ALT_SCREEN_TEARDOWN = "\u001b[?1049l";
export const CURSOR_HIDE = "\u001b[?25l";
export const CURSOR_SHOW = "\u001b[?25h";
export const FRAME_END = "\u001b[?2026l";
export const TIMEOUT_MS = 8_000;
export const NODE_PTY_PROBE_TIMEOUT_MS = 1_000;
export const NODE_PTY_PROBE_OUTPUT = "sytui-pty-probe";
