import type { DocumentEditorController } from "./document-editor.ts";
import type { TextInputWordPolicy } from "./text-input-navigation.ts";

export interface DocumentEditorInputViewport {
  readonly topLine: number;
  readonly leftColumn: number;
  readonly width: number;
  readonly height: number;
}

export interface DocumentEditorInputControllerOptions {
  readonly editor: DocumentEditorController;
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly maxHistory?: number;
  readonly viewport?: DocumentEditorInputViewport;
  /** Word movement policy used by the virtual document adapter. */
  readonly wordPolicy?: TextInputWordPolicy;
}

/** Accepts selected text before a document cut commits. */
export type DocumentEditorInputClipboardWriter = (text: string) => boolean | undefined;

export interface DocumentEditorInputSnapshot {
  readonly kind: "document-editor-input";
  readonly generation: bigint;
  readonly revision: bigint;
  readonly status: "active";
  readonly length: number;
  readonly lineCount: number | undefined;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectedLength: number;
  readonly focused: boolean;
  readonly wordPolicy: TextInputWordPolicy;
  /** Present only when the complete document fits the bounded input value. */
  readonly value?: string;
  readonly viewport: DocumentEditorInputViewport;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly composition: Readonly<{
    readonly start: number;
    readonly end: number;
    readonly text: string;
    readonly cursor: number;
    readonly selectionStart: number;
    readonly selectionEnd: number;
  }> | null;
}

export interface DocumentEditorInputDispatch {
  readonly commandId: string;
  readonly changed: boolean;
  readonly activated: boolean;
  readonly snapshot: DocumentEditorInputSnapshot;
}
