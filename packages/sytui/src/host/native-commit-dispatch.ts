import type {
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeSessionHandle,
} from "./native.ts";
import { isNativeError, isNativeUint8Array } from "../runtime/native-safe.ts";

const NATIVE_OUTPUT_DESYNCHRONIZED_REJECTION =
  "SYTUI_NAPI_INVALID_STATE: native terminal output is desynchronized; submit a full-frame recovery commit";

type NativePreAdmissionDesyncRejection = Error & {
  readonly message: typeof NATIVE_OUTPUT_DESYNCHRONIZED_REJECTION;
};

/** Native refused a commit before admission because earlier output needs a recovery frame. */
export function isNativePreAdmissionDesyncRejection(
  error: unknown,
): error is NativePreAdmissionDesyncRejection {
  if (!isNativeError(error)) return false;
  try {
    return error.message === NATIVE_OUTPUT_DESYNCHRONIZED_REJECTION;
  } catch {
    // A throwing message getter on a hostile error is not the desync rejection.
    return false;
  }
}

/** Routes a bytes-only or context-bearing submission to the matching native commit entry point. */
export function commitNativeSubmission(
  session: NativeSessionHandle,
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitAcknowledgement {
  if (isNativeUint8Array(submission)) return session.commit(submission);
  if (submission.context !== undefined) {
    const commitWithContext = session.commitWithContext;
    if (commitWithContext === undefined) {
      throw new Error("native session cannot admit a context-bearing commit");
    }
    return commitWithContext.call(session, submission.bytes, submission.context);
  }
  return session.commit(submission.bytes);
}
