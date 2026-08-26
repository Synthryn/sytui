import type {
  NativeInputAdmission,
  NativeInputDrain,
  NativeInputFeedAcknowledgement,
} from "./native.ts";

type NativeArtifactInvalid = (message: string, artifactPath: string) => Error;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function nativeBytes(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw invalid(`the artifact returned a non-byte result for ${operation}`, artifactPath);
  }
  return new Uint8Array(value);
}

export function nativeInputAdmission(
  value: unknown,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): NativeInputAdmission {
  if (!isRecord(value)) {
    throw invalid("the artifact returned an invalid input admission witness", artifactPath);
  }
  const sequence = value.sequence;
  const rawAdmissionId = value.admission_id ?? value.admissionId;
  const admissionId = rawAdmissionId === "" ? undefined : rawAdmissionId;
  const transaction = value.transaction;
  const sceneRevision = value.scene_revision ?? value.sceneRevision;
  const rootEpoch = value.root_epoch ?? value.rootEpoch;
  if (
    typeof sequence !== "string" ||
    (admissionId !== undefined && typeof admissionId !== "string") ||
    typeof transaction !== "string" ||
    typeof sceneRevision !== "string" ||
    typeof rootEpoch !== "string"
  ) {
    throw invalid("the artifact returned malformed input admission witness fields", artifactPath);
  }
  return Object.freeze({
    sequence,
    ...(admissionId === undefined ? {} : { admissionId }),
    transaction,
    sceneRevision,
    rootEpoch,
  });
}

export function nativeInputFeedAcknowledgement(
  value: unknown,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): NativeInputFeedAcknowledgement {
  if (!isRecord(value)) {
    throw invalid("the artifact returned an invalid input feed acknowledgement", artifactPath);
  }
  const count = value.count;
  const rawAdmissionId = value.admission_id ?? value.admissionId;
  const admissionId = rawAdmissionId === "" ? null : rawAdmissionId;
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    (admissionId !== null && admissionId !== undefined && typeof admissionId !== "string")
  ) {
    throw invalid(
      "the artifact returned malformed input feed acknowledgement fields",
      artifactPath,
    );
  }
  return Object.freeze({
    count,
    admissionId: admissionId === undefined ? null : admissionId,
  });
}

export function nativeInputDrain(
  value: unknown,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): NativeInputDrain {
  if (!isRecord(value) || !Array.isArray(value.admissions)) {
    throw invalid("the artifact returned an invalid input drain result", artifactPath);
  }
  return Object.freeze({
    bytes: nativeBytes(value.bytes, "input event drain", artifactPath, invalid),
    admissions: Object.freeze(
      value.admissions.map((admission: unknown) =>
        nativeInputAdmission(admission, artifactPath, invalid),
      ),
    ),
  });
}
