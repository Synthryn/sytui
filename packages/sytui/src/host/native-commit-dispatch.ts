import type {
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeSessionHandle,
} from "./native.ts";
import { isNativeUint8Array } from "../runtime/native-safe.ts";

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
