import { ACCESSIBILITY_BRIDGE_REVISION } from "../core/index.ts";
import {
  ACCESSIBILITY_REVISION,
  redactedCauseMetadata,
  type ContractCauseMetadata,
} from "../spec/index.ts";

export type AccessibilityNativeHostErrorCode =
  | "SYTUI_ACCESSIBILITY_HOST_CLOSED"
  | "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED"
  | "SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT"
  | "SYTUI_ACCESSIBILITY_HOST_NEGOTIATION_REQUIRED"
  | "SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED"
  | "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE"
  | "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE";

interface AccessibilityNativeHostErrorSummary {
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

const ACCESSIBILITY_HOST_ERROR_SUMMARIES = Object.freeze({
  SYTUI_ACCESSIBILITY_HOST_CLOSED: Object.freeze({
    expected: "an open optional accessibility host",
    received: "optional accessibility host is closed",
    remedy: "create a fresh optional accessibility host",
  }),
  SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED: Object.freeze({
    expected: "the current bridge revision and a representable accessibility projection",
    received: "optional accessibility host revision or projection vocabulary is incompatible",
    remedy: `advertise bridge ${ACCESSIBILITY_BRIDGE_REVISION} and accessibility contract ${ACCESSIBILITY_REVISION}, 0.7, 0.6, 0.5, 0.4, 0.3, or 0.2, or remove unsupported semantic roles`,
  }),
  SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT: Object.freeze({
    expected: "a bounded UTF-8 accessibility protocol line",
    received: "optional accessibility host line exceeded its configured boundary",
    remedy: "split the message or increase the explicitly configured line limit",
  }),
  SYTUI_ACCESSIBILITY_HOST_NEGOTIATION_REQUIRED: Object.freeze({
    expected: "an accepted accessibility protocol revision",
    received: "optional accessibility host peer has not completed revision negotiation",
    remedy: "exchange the line protocol hello before sending accessibility actions",
  }),
  SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED: Object.freeze({
    expected: "a versioned accessibility protocol line",
    received: "optional accessibility host protocol line was malformed",
    remedy: "send one canonical JSON hello, action, or resync line",
  }),
  SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE: Object.freeze({
    expected: "a cooperating native host transport",
    received: "optional accessibility host transport failed",
    remedy: "repair the injected transport or leave the optional feature unavailable",
  }),
  SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE: Object.freeze({
    expected: "an injected cooperating native host transport",
    received: "optional accessibility host is unavailable",
    remedy: "install a compatible cooperating host before enabling the optional feature",
  }),
}) satisfies Readonly<
  Record<AccessibilityNativeHostErrorCode, AccessibilityNativeHostErrorSummary>
>;

export class AccessibilityNativeHostError extends Error {
  readonly code: AccessibilityNativeHostErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly cause: ContractCauseMetadata | null;

  constructor(code: AccessibilityNativeHostErrorCode, cause?: unknown) {
    const summary = ACCESSIBILITY_HOST_ERROR_SUMMARIES[code];
    super(`${code}: ${summary.received}`);
    this.name = "AccessibilityNativeHostError";
    this.code = code;
    this.expected = summary.expected;
    this.received = summary.received;
    this.remedy = summary.remedy;
    this.cause = cause === undefined ? null : redactedCauseMetadata(cause);
  }
}
