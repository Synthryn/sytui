import type {
  NativeCapabilitySnapshot,
  NativeColorDepth,
  NativeOutputProfile,
  NativeOverlay,
  NativeTargetBinding,
  NativeTerminalModes,
} from "./native.ts";
import type { NativeGraphicsPlan } from "./native-graphics.ts";
import type { UnicodeProfileId } from "@sytui/core";

/** Public scene metadata carried with an admitted native mutation. */
export interface NativeCommitContext {
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  readonly frame?: string;
  readonly targetBindings?: readonly NativeTargetBinding[];
  readonly overlays?: readonly NativeOverlay[];
  readonly colorDepth?: NativeColorDepth;
  readonly noColor?: boolean;
  readonly profile?: NativeOutputProfile;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly capabilitySnapshot?: NativeCapabilitySnapshot;
  readonly modes?: NativeTerminalModes;
  readonly fullFrame?: boolean;
  readonly recoveryOfTransaction?: string;
  readonly graphics?: NativeGraphicsPlan;
}
