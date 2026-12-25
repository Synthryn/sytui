/** This package's own directory: a stack frame inside it is not the application's. */
const OWN_DIRECTORY = new URL("..", import.meta.url).pathname;

/** Point at the first line of application code a thrown error went through: "see chat.tsx:81". */
export function applicationFrameRemedy(cause: unknown): string | undefined {
  let stack: unknown;
  try {
    stack = cause instanceof Error ? cause.stack : undefined;
  } catch {
    // A hostile error whose stack throws has no frame to name.
    return undefined;
  }
  if (typeof stack !== "string") return undefined;
  for (const line of stack.split("\n")) {
    const frame = /^\s+at (?:.*\()?(?:file:\/\/)?([^()]+?):(\d+):\d+\)?$/u.exec(line);
    const file = frame?.[1];
    if (file === undefined || file.startsWith("node:")) continue;
    if (file.includes("/node_modules/") || file.startsWith(OWN_DIRECTORY)) continue;
    return `see ${file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1)}:${frame?.[2]}`;
  }
  return undefined;
}
