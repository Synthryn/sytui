import type { InteractionResult } from "@sytui/core";
import type { SemanticEvent } from "./event-decoder.ts";
import type { NativeIdentityIndex, NativeInputAdmission } from "./native-interaction-evidence.ts";
import { failure, routeError, success } from "./render-publication-private.ts";

const MAX_UINT64 = (1n << 64n) - 1n;

export function staleError(
  operation: string,
  expected: string,
  received: string,
): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-target-invalid",
      operation,
      expected,
      received,
      "discard stale native evidence or input and wait for the next committed sequence",
    ),
  );
}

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

export function validateInputAdmission(
  admission: NativeInputAdmission,
  evidence: NativeIdentityIndex,
  event: SemanticEvent,
): InteractionResult<boolean> {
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
    if (
      transaction !== evidence.commit.transaction ||
      sceneRevision !== evidence.commit.sceneRevision ||
      rootEpoch !== evidence.commit.rootEpoch
    ) {
      return staleError(
        "interaction.native.route",
        `input admitted for native commit ${evidence.commit.transaction}/${evidence.commit.sceneRevision}/${evidence.commit.rootEpoch}`,
        `${transaction}/${sceneRevision}/${rootEpoch}`,
      );
    }
    return success(true);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a canonical native input admission watermark",
      cause instanceof Error ? cause.message : "malformed input admission watermark",
    );
  }
}

function canonicalDecimal(value: string, label: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) throw new TypeError(`${label} must be decimal`);
  const parsed = BigInt(value);
  if (parsed < 0n || parsed > MAX_UINT64)
    throw new RangeError(`${label} exceeds the unsigned 64-bit bound`);
  return parsed.toString(10);
}
