import { unreachable } from "../runtime/unreachable.ts";
import type { TerminalMode } from "./mode-lease.ts";

export type StdioTerminalMode =
  | "alternateScreen"
  | "bracketedPaste"
  | "cursor"
  | "focus"
  | "kittyKeyboard"
  | "mouse";

export function toTerminalMode(mode: StdioTerminalMode): TerminalMode {
  switch (mode) {
    case "alternateScreen":
      return "alternate-screen";
    case "bracketedPaste":
      return "bracketed-paste";
    case "cursor":
      return "cursor";
    case "focus":
      return "focus";
    case "kittyKeyboard":
      return "kitty-keyboard";
    case "mouse":
      return "mouse";
    default:
      return unreachable(mode);
  }
}

export function fromTerminalMode(mode: TerminalMode): StdioTerminalMode | null {
  switch (mode) {
    case "alternate-screen":
      return "alternateScreen";
    case "bracketed-paste":
      return "bracketedPaste";
    case "cursor":
      return "cursor";
    case "focus":
      return "focus";
    case "kitty-keyboard":
      return "kittyKeyboard";
    case "mouse":
      return "mouse";
    case "raw":
      return null;
    default:
      return unreachable(mode);
  }
}
