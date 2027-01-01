import { win32 } from "node:path";
import { environmentValue } from "./env.ts";

/**
 * The PowerShell that is part of Windows, or null when the folder of Windows is not known. By its
 * name alone it would first be looked for in the folder the app was started in.
 */
export function windowsPowerShell(): string | null {
  const root = environmentValue("SystemRoot");
  if (root === undefined || !win32.isAbsolute(root)) return null;
  return win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
