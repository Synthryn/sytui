/** This package's own directory: a stack frame inside it is not the application's. */
const OWN_DIRECTORY = new URL("..", import.meta.url).pathname;

/** A file URL's name as it is on disk; one with a malformed escape stays as it is. */
function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Point at the first line of application code a thrown error went through: "see chat.tsx:81". */
export function applicationFrameRemedy(cause: unknown): string | undefined {
  let stack: unknown;
  try {
    if (!(cause instanceof Error)) return undefined;
    stack = cause.stack;
    // The stack starts with the message, which may quote another program's trace.
    const message: unknown = cause.message;
    if (typeof stack === "string" && typeof message === "string") {
      const at = stack.indexOf(message);
      if (at !== -1) stack = stack.slice(at + message.length);
    }
  } catch {
    // A hostile error whose stack throws has no frame to name.
    return undefined;
  }
  if (typeof stack !== "string") return undefined;
  for (const line of stack.split("\n")) {
    const frame = /^\s+at (?:.*\()?(file:\/\/)?([^()]+?):(\d+):\d+\)?$/u.exec(line);
    const file = frame?.[2];
    if (file === undefined || file.startsWith("node:")) continue;
    // Windows frames spell paths with backslashes and no leading slash.
    const path = file.replaceAll("\\", "/");
    const rooted = path.startsWith("/") ? path : `/${path}`;
    if (rooted.includes("/node_modules/") || rooted.startsWith(OWN_DIRECTORY)) continue;
    const name = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1);
    return `see ${frame?.[1] === undefined ? name : decoded(name)}:${frame?.[3]}`;
  }
  return undefined;
}
