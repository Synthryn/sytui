export const MAX_UTILITY_COUNT = 256;
export const MAX_UTILITY_LENGTH = 128;
export const MAX_STYLE_VALUE = 32_768;
export const MAX_TOKEN_COUNT = 256;
export const MAX_VARIANT_TEXT_LENGTH = 128;
export const MAX_VARIANT_COLLECTION = 256;

export const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
export const STYLE_CONDITION_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+/-]{0,127}$/u;
export const ANSI16_COLOR_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "bright-black",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-magenta",
  "bright-cyan",
  "bright-white",
] as const;
export const ANSI16_COLOR_NAME_SET = new Set<string>(ANSI16_COLOR_NAMES);
export const COLOR_LITERAL_PREFIXES = [
  "ansi16:",
  "ansi16-",
  "ansi256:",
  "ansi256-",
  "truecolor:",
  "truecolor-",
  "rgb:",
  "rgb-",
] as const;
export const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;
