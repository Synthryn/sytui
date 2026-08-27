import { documentError, type DocumentError } from "./document-source.ts";
import type { DocumentEditorInputSnapshot } from "./document-editor-input-types.ts";

export function notifyDocumentInput(
  snapshot: DocumentEditorInputSnapshot,
  listeners: Array<(snapshot: DocumentEditorInputSnapshot) => void>,
  setNotifying: (notifying: boolean) => void,
  listenerFailure: DocumentError | null,
  setListenerFailure: (failure: DocumentError) => void,
): void {
  const listenersSnapshot = listeners.slice();
  setNotifying(true);
  try {
    for (const listener of listenersSnapshot) {
      try {
        listener(snapshot);
      } catch (cause: unknown) {
        if (listenerFailure === null) {
          setListenerFailure(
            Object.freeze({
              ...documentError(
                "listener-failed",
                "editor-input.notify",
                ["a non-throwing subscriber"],
                [cause instanceof Error ? cause.name : typeof cause],
                "repair or remove the subscriber before dispatching again",
              ),
              code: "listener-failed" as const,
            }),
          );
        }
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      }
    }
  } finally {
    setNotifying(false);
  }
}
