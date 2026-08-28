/**
 * The native custom-surface bridge is deliberately not re-exported by the
 * public core entrypoint.  Host packages use this module through the explicit
 * private package subpath while all authority stays in the module-local maps.
 */
export { admitNativeCustomSurfaceSnapshot } from "./custom-surface-admission.ts";
export {
  customSurfaceDescriptorData,
  registerCustomSurfaceNativeReceipt,
  registerCustomSurfaceNativeSession,
} from "./custom-surface-authority.ts";
export type {
  CustomSurfaceDescriptorData,
  CustomSurfaceNativeSessionCapability,
} from "./custom-surface-authority.ts";
