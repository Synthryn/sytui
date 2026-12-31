/** A string of the library's own with its signs spelled in ASCII, for `styleEnvironment.ascii`. */
export const asciiText = (text: string): string =>
  text.replaceAll("\u2026", "...").replaceAll("\u2191\u2193", "Up/Down");
