import type { RenderPublicationAttempt, RenderPublicationControl } from "./interaction-host.ts";

const RENDER_PUBLICATIONS = new WeakMap<object, RenderPublicationControl>();

export function registerRenderPublicationControl(
  host: object,
  control: RenderPublicationControl,
): void {
  RENDER_PUBLICATIONS.set(host, control);
}

export function getRenderPublicationControl(host: object): RenderPublicationControl {
  const control = RENDER_PUBLICATIONS.get(host);
  if (control === undefined) throw new Error("unrecognized render publication host");
  return control;
}

export function getPreparingRenderPublication(host: object): RenderPublicationAttempt | null {
  return getRenderPublicationControl(host).preparing();
}

export function subscribeAcceptedRenderPublication(
  host: object,
  listener: (attempt: RenderPublicationAttempt) => void,
): () => void {
  return getRenderPublicationControl(host).subscribe(listener);
}

export function observeAcceptedRenderPublication(
  host: object,
  listener: (attempt: RenderPublicationAttempt) => void,
): () => void {
  return getRenderPublicationControl(host).observe(listener);
}
