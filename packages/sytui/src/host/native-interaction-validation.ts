import { unreachable } from "../runtime/unreachable.ts";
import { success } from "../runtime/result.ts";
import type { InteractionResult } from "../core/interaction-shared.ts";
import type { InputInteractionHost } from "./interaction-host.ts";
import type { SemanticEvent, SemanticEventTarget } from "./event-decoder.ts";
import { canonicalDecimal, commitSupersededBy } from "./native-input-record-route.ts";
import {
  validateNativeTarget,
  type NativeInputAdmission,
  type NativeIdentityIndex,
  staleError,
  targetError,
} from "./native-interaction-evidence.ts";

export const MAX_UINT64 = (1n << 64n) - 1n;

export function validateEventSequence(
  event: SemanticEvent,
  previous: bigint,
): InteractionResult<bigint> {
  let sequence: bigint;
  try {
    sequence = event.sequence;
    if (typeof sequence !== "bigint" || sequence <= 0n || sequence > MAX_UINT64)
      throw new RangeError("event sequence is out of range");
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a positive monotonic native event sequence",
      cause instanceof Error ? cause.message : "malformed event sequence",
    );
  }
  if (sequence <= previous)
    return staleError(
      "interaction.native.route",
      `an event sequence after ${previous.toString(10)}`,
      sequence.toString(10),
    );
  return success(sequence);
}

// Wheel runs keep the exact-commit rule; every other pointer event is hit-tested at dispatch.
export function isPointerButton(event: SemanticEvent): boolean {
  return event.kind === "pointer" && event.phase !== "wheel";
}

export function validateInputAdmission(
  admission: NativeInputAdmission,
  evidence: NativeIdentityIndex,
  event: SemanticEvent,
): InteractionResult</* admitted under an earlier commit than the evidence */ boolean> {
  try {
    if (admission.sequence === undefined) {
      return staleError(
        "interaction.native.route",
        `input admission sequence ${event.sequence.toString(10)}`,
        "missing",
      );
    }
    const sequence = canonicalDecimal(admission.sequence, "input admission sequence");
    if (sequence !== event.sequence.toString(10)) {
      return staleError(
        "interaction.native.route",
        `input admission sequence ${event.sequence.toString(10)}`,
        sequence,
      );
    }
    const transaction = canonicalDecimal(admission.transaction, "input admission transaction");
    const sceneRevision = canonicalDecimal(
      admission.sceneRevision,
      "input admission scene revision",
    );
    const rootEpoch = canonicalDecimal(admission.rootEpoch, "input admission root epoch");
    const earlier =
      transaction !== evidence.commit.transaction ||
      sceneRevision !== evidence.commit.sceneRevision ||
      rootEpoch !== evidence.commit.rootEpoch;
    // A pointer admitted under an older commit is hit-tested against the current one.
    if (
      earlier &&
      !(
        isPointerButton(event) &&
        commitSupersededBy({ transaction, sceneRevision, rootEpoch }, evidence)
      )
    ) {
      return staleError(
        "interaction.native.route",
        `input admitted for native commit ${evidence.commit.transaction}/${evidence.commit.sceneRevision}/${evidence.commit.rootEpoch}`,
        `${transaction}/${sceneRevision}/${rootEpoch}`,
      );
    }
    return success(earlier);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a canonical native input admission watermark",
      cause instanceof Error ? cause.message : "malformed input admission watermark",
    );
  }
}

function validateLifecycleSession(
  event: Extract<SemanticEvent, { readonly kind: "lifecycle" }>,
  expectedSession: string,
): InteractionResult<boolean> {
  if (typeof event.session !== "bigint" || event.session <= 0n)
    return targetError(
      "interaction.native.lifecycle",
      "a positive session generation",
      "malformed lifecycle session",
    );
  const session = event.session.toString(10);
  if (session === expectedSession) return success(true);
  return targetError(
    "interaction.native.lifecycle",
    `session generation ${expectedSession}`,
    session,
  );
}

export function validateEventIdentity(
  event: SemanticEvent,
  expectedSession: string,
  artifacts: NonNullable<InputInteractionHost["artifacts"]>,
  evidence: NativeIdentityIndex,
): InteractionResult<SemanticEventTarget | null> {
  const checked = validateNativeTarget(
    nativeEventTarget(event),
    expectedSession,
    artifacts,
    evidence,
  );
  if (!checked.ok) return checked;
  if (event.kind === "lifecycle") {
    const session = validateLifecycleSession(event, expectedSession);
    if (!session.ok) return session;
  }
  return checked;
}

export function parseSession(value: string): bigint | null {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= MAX_UINT64 ? parsed : null;
}

export function nativeEventTarget(event: SemanticEvent): SemanticEventTarget | null {
  switch (event.kind) {
    case "key":
    case "pointer":
    case "focus":
    case "command":
    case "diagnostic":
      return event.target;
    case "resize":
    case "lifecycle":
      return null;
    default:
      return unreachable(event);
  }
}
