import { spawn } from "node:child_process";
import { isSafeHyperlinkUri } from "../core/link-policy.ts";
import { environmentValue } from "../env/env.ts";

/** Web and mail only: opening a local file can run it. Over SSH the opener is on the wrong machine. */
const OPENABLE = /^(?:https?|mailto):/iu;

/**
 * Hands an address to the desktop's opener, without a shell. Used where the terminal cannot open
 * it itself because the text is a picture. Returns whether an opener was started; a missing one
 * leaves the press without effect.
 */
export function openAddress(
  address: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!OPENABLE.test(address) || !isSafeHyperlinkUri(address)) return false;
  if (["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"].some((name) => environmentValue(name))) {
    return false;
  }
  const [command, ...args] =
    platform === "darwin"
      ? ["open", address]
      : platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", address]
        : ["xdg-open", address];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
  return true;
}
