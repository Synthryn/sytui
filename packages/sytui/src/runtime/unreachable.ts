/** Ends a switch over a closed union: a new member is a compile error here and a thrown error at run time. */
export function unreachable(value: never): never {
  throw new Error(`unreachable value: ${String(value)}`);
}
