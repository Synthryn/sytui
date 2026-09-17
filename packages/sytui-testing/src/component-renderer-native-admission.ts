import { DEFAULT_UNICODE_PROFILE, type UnicodeProfileId } from "@sytui/core";
import { renderNativeCustomSurface } from "@sytui/host-node/_private/custom-surface";
import { contractErrorContext, contractFailure, SYTUI_CORE_REVISION } from "@sytui/spec";
import type { NativeSurfaceAdmission } from "@sytui/jsx/_internal/semantic-projection";

export function createNativeSurfaceAdmission(
  session: Parameters<typeof renderNativeCustomSurface>[0],
  unicodeProfile?: UnicodeProfileId,
): NativeSurfaceAdmission {
  const expectedProfile = unicodeProfile ?? DEFAULT_UNICODE_PROFILE;
  return (descriptor) => {
    if (descriptor.context.profile !== expectedProfile) {
      return contractFailure({
        class: "contract-mismatch",
        code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
        context: contractErrorContext({
          contractId: "sytui.core",
          contractRevision: SYTUI_CORE_REVISION,
        }),
        expected: [expectedProfile],
        operation: "boundary.parse",
        received: [descriptor.context.profile],
        remedy: "render the custom surface with the active renderer Unicode profile",
      });
    }
    return renderNativeCustomSurface(session, descriptor);
  };
}
