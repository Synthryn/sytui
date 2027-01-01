import { spawn } from "node:child_process";
import { isSafeHyperlinkUri } from "../core/link-policy.ts";
import { environmentValue } from "../env/env.ts";
import { windowsProgram } from "../env/windows-program.ts";

/** Web and mail only: opening a local file can run it. Over SSH the opener is on the wrong machine. */
const OPENABLE = /^(?:https?|mailto):/iu;

/** Whether a press on a link to `address` may hand it to the desktop's opener. */
export function isOpenable(address: string): boolean {
  return OPENABLE.test(address) && isSafeHyperlinkUri(address);
}

/**
 * Hands an address to the desktop's opener, without a shell: what a press on a link does when the
 * app gave it no handler. Returns whether an opener was started; a missing one leaves the press
 * without effect. Nothing is started unless a person is at this process's terminal.
 */
export function openAddress(
  address: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!isOpenable(address) || !process.stdout.isTTY) return false;
  if (["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"].some((name) => environmentValue(name))) {
    return false;
  }
  const [command, ...args] =
    platform === "darwin"
      ? ["open", address]
      : platform === "win32"
        ? [windowsProgram("rundll32.exe"), "url.dll,FileProtocolHandler", address]
        : ["xdg-open", address];
  if (command === null || command === undefined) return false;
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
  return true;
}
