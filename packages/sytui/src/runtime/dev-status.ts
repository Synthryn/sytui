import { isRecord } from "./guards.ts";

/**
 * The message `sytui dev` shows on the app's screen. It lives on `globalThis` because the dev
 * preload and the app may each load their own copy of this package.
 */
export interface DevStatus {
  text: string | null;
  readonly listeners: Set<() => void>;
}

const KEY = Symbol.for("sytui.dev.status");

/** Another copy of the package made it, so the shape is what tells. */
const isDevStatus = (value: unknown): value is DevStatus =>
  isRecord(value) && value["listeners"] instanceof Set;

export function devStatus(): DevStatus {
  const held: unknown = Reflect.get(globalThis, KEY);
  if (isDevStatus(held)) return held;
  const status: DevStatus = { text: null, listeners: new Set() };
  Reflect.set(globalThis, KEY, status);
  return status;
}

export function setDevStatus(text: string | null): void {
  const status = devStatus();
  status.text = text;
  for (const listener of status.listeners) listener();
}
