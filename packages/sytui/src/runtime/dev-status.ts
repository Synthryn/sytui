/**
 * The message `sytui dev` shows on the app's screen. It lives on `globalThis` because the dev
 * preload and the app may each load their own copy of this package.
 */
export interface DevStatus {
  text: string | null;
  readonly listeners: Set<() => void>;
}

const KEY = Symbol.for("sytui.dev.status");

export function devStatus(): DevStatus {
  const holder = globalThis as { [KEY]?: DevStatus };
  holder[KEY] ??= { text: null, listeners: new Set() };
  return holder[KEY];
}

export function setDevStatus(text: string | null): void {
  const status = devStatus();
  status.text = text;
  for (const listener of status.listeners) listener();
}
