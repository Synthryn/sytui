import { getRenderPublicationControl, type RenderPublicationAttempt } from "./interaction-host.ts";
export {
  getPreparingRenderPublication,
  subscribeAcceptedRenderPublication,
  type RenderPublicationAttempt,
} from "./interaction-host.ts";

export function quarantineAcceptedRenderPublication(
  host: object,
  attempt: RenderPublicationAttempt,
): boolean {
  return getRenderPublicationControl(host).quarantineAccepted(attempt);
}
