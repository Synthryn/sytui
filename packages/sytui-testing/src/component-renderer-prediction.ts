import { predictedInitialFocus, type InputInteractionArtifactSnapshot } from "@sytui/host-node";

type Prepared<Value extends { readonly artifacts: InputInteractionArtifactSnapshot }> =
  | Readonly<{ ok: true; value: Value }>
  | Readonly<{ ok: false; error: unknown }>;

/**
 * Prepare a render, styled for the target publication will focus when the
 * caller left focus unspecified, matching applications. An explicit `null`
 * renders without focus. Focus styles can change
 * eligibility, so the prediction is kept only when publication would still
 * choose the same target.
 */
export function prepareWithPredictedFocus<
  Value extends { readonly artifacts: InputInteractionArtifactSnapshot },
  Result extends Prepared<Value>,
>(
  prepare: (focusedNodeId: bigint | null | undefined) => Result,
  focusedNodeId: bigint | null | undefined,
): Result {
  const prepared = prepare(focusedNodeId);
  if (!prepared.ok || focusedNodeId !== undefined) return prepared;
  const predicted = predictedInitialFocus(prepared.value.artifacts);
  if (predicted === null) return prepared;
  const focused = prepare(predicted);
  if (!focused.ok) return focused;
  return predictedInitialFocus(focused.value.artifacts) === predicted ? focused : prepared;
}
