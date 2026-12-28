/**
 * Text from outside the program made safe to write to the terminal yourself (`console.log`,
 * `process.stdout.write`): every C0, DEL and C1 control except newline and tab is removed, so
 * it cannot start an escape sequence. Components do this on their own.
 */
export function terminalSafe(text: string): string {
  return text.replace(/(?![\n\t])\p{Cc}/gu, "");
}
