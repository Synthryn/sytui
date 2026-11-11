import type { NodeHostReadReceipt } from "./host-node.ts";
import type {
  TerminalAppInputAdmissionPolicy,
  TerminalAppNativeOnlyRenderOutput,
  TerminalAppRenderOutput,
  TerminalAppRenderResult,
} from "./app.ts";

/** Filter a parser-read batch through the route-fenced admission policy; native-routed input was admitted natively. */
export function admitHostInput(
  policy: TerminalAppInputAdmissionPolicy | null,
  capabilities: {
    readonly route: string;
    readonly routeGeneration: string;
    readonly epoch: string;
  },
  input: NodeHostReadReceipt,
): NodeHostReadReceipt {
  if (policy === null || input.outcome !== "events" || input.nativeRouted === true) return input;
  const events = policy(input.events, {
    route: capabilities.route,
    routeGeneration: capabilities.routeGeneration,
    epoch: capabilities.epoch,
  });
  if (events === input.events) return input;
  return Object.freeze({ ...input, events: Object.freeze([...events]) });
}

export function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    const details = cause as Error & {
      readonly code?: unknown;
      readonly expected?: unknown;
      readonly received?: unknown;
    };
    if (
      typeof details.code === "string" &&
      typeof details.expected === "string" &&
      typeof details.received === "string"
    ) {
      return `${details.code}: expected ${details.expected}; received ${details.received}`;
    }
    return cause.message;
  }
  return "terminal app boundary failed without an Error cause";
}

export const isTerminalAppRenderOutput = (
  rendered: TerminalAppRenderResult,
): rendered is TerminalAppRenderOutput =>
  typeof rendered === "object" &&
  rendered !== null &&
  !Array.isArray(rendered) &&
  !("nativeOnly" in rendered && rendered.nativeOnly === true) &&
  "frame" in rendered;

export const isTerminalAppNativeOnlyRenderOutput = (
  rendered: TerminalAppRenderResult,
): rendered is TerminalAppNativeOnlyRenderOutput =>
  typeof rendered === "object" &&
  rendered !== null &&
  !Array.isArray(rendered) &&
  !("frame" in rendered) &&
  "nativeOnly" in rendered &&
  rendered.nativeOnly &&
  typeof rendered.nativeFrameId === "string" &&
  rendered.nativeFrameId.length > 0;
