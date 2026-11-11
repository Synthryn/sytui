/** `nativeMessages()` of a fake artifact; the classified texts are irrelevant to those tests. */
export function fixtureNativeMessages(): Record<string, string> {
  return {
    queueFull: "fixture queue full",
    residentLimit: "fixture resident limit",
    incompleteDisposal: "fixture incomplete disposal",
  };
}
