import { invalidNativeArtifact } from "./native-loader-error.ts";
import { nativeFailureMessage } from "../runtime/native-safe.ts";

/** Messages the Rust core owns and the host classifies native errors by. */
export interface NativeMessages {
  /** Drainable admission refusal: the queue is full and the worker frees room as it drains. */
  readonly queueFull: string;
  /** Permanent admission refusal: no wait can admit the work. */
  readonly residentLimit: string;
  /** Retryable disposal error: the worker missed its shutdown deadline. */
  readonly incompleteDisposal: string;
}

const KEYS = ["queueFull", "residentLimit", "incompleteDisposal"] as const;

/** Every loaded artifact's messages: an error may come from any session this process opened. */
const loadedMessages: NativeMessages[] = [];

/** Validates what an artifact's `nativeMessages()` returned and records it for classification. */
export function admitNativeMessages(value: unknown, artifactPath: string): NativeMessages {
  const read = (key: (typeof KEYS)[number]): unknown =>
    value !== null && typeof value === "object" ? Reflect.get(value, key) : undefined;
  const [queueFull, residentLimit, incompleteDisposal] = KEYS.map(read);
  if (
    typeof queueFull !== "string" ||
    typeof residentLimit !== "string" ||
    typeof incompleteDisposal !== "string" ||
    ![queueFull, residentLimit, incompleteDisposal].every((message) => message.length > 0)
  ) {
    throw invalidNativeArtifact("the artifact returned malformed native messages", artifactPath);
  }
  const messages: NativeMessages = Object.freeze({ queueFull, residentLimit, incompleteDisposal });
  loadedMessages.push(messages);
  return messages;
}

/** Whether `error` is a native refusal that a wait for the draining worker can clear. */
export function isNativeQueueFull(error: unknown): boolean {
  const text = nativeFailureMessage(error, "");
  return loadedMessages.some(({ queueFull }) => text.includes(queueFull));
}

/** Whether `error` refuses the work for what it is: asked again, it would be refused again. */
export function isNativePermanentRefusal(error: unknown): boolean {
  const text = nativeFailureMessage(error, "");
  return (
    /^SYTUI_NAPI_(?:INVALID_INPUT|UNSUPPORTED):/u.test(text) ||
    loadedMessages.some(({ residentLimit }) => text.includes(residentLimit))
  );
}

/** Whether `error` is the retryable incomplete-shutdown report of a native session. */
export function isNativeIncompleteDisposal(error: unknown): boolean {
  const text = nativeFailureMessage(error, "");
  return loadedMessages.some(({ incompleteDisposal }) => text.includes(incompleteDisposal));
}
