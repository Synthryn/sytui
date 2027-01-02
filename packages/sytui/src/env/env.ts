// The only module that reads `process.env`: `pnpm run docs:reference:check` fails when a variable
// read here has no entry in docs/reference/environment-notes.json.

export type Environment = Readonly<Record<string, string | undefined>>;

export function processEnvironment(): Environment {
  return process.env;
}

/** The settings of the whole process, for an app on another terminal than the process's own. */
export function processWideSettings(): Environment {
  return { SYTUI_LOG: process.env.SYTUI_LOG, SYTUI_PROFILE: process.env.SYTUI_PROFILE };
}

export function environmentValue(name: string): string | undefined {
  return process.env[name];
}

/** `NODE_ENV=production` switches development-only diagnostics off. */
export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * A variable as a plain data property, or `undefined`. A getter or a throwing proxy on the
 * environment object is never invoked.
 */
export function readEnvironmentValue(key: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(process.env, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    // A hostile environment object that throws is treated as an unset key.
    return undefined;
  }
}

// Logging is process-wide (one logger and file), so the earliest running app's setting decides,
// as it does natively.
const appLogSettings = new Map<string, string>();

/** `SYTUI_LOG` (`<level>[,file=<path>]`), unless a running app's configuration chose one. */
export function logSetting(): string | undefined {
  return appLogSettings.values().next().value ?? process.env.SYTUI_LOG;
}

/** Register one app's configured log setting; the returned function removes it. */
export function publishAppLog(appId: string, log: string): () => void {
  if (log !== "") appLogSettings.set(appId, log);
  return () => {
    appLogSettings.delete(appId);
  };
}

/** `SYTUI_RENDERER` (`auto`, `cell` or `kitty`); an app's configuration passes its own choice to its session. */
export function rendererSetting(): string | undefined {
  return process.env.SYTUI_RENDERER;
}

/** `SYTUI_ESCAPE_TIMEOUT_MS`: how long a bare Escape waits for more bytes; other values are ignored. */
export function escapeTimeoutSetting(): number | undefined {
  const value = Number(process.env.SYTUI_ESCAPE_TIMEOUT_MS);
  return Number.isInteger(value) && value > 0 && value <= 0xffff_ffff ? value : undefined;
}

/** `SYTUI_SHIFT_CLICK=1`: the app takes Shift+click from the terminal (XTSHIFTESCAPE). */
export function shiftClickSetting(): boolean {
  return process.env.SYTUI_SHIFT_CLICK === "1";
}

/** `SYTUI_PROFILE`: `1`, `0` or a frame budget in milliseconds. */
export function profileSetting(): string | undefined {
  return process.env.SYTUI_PROFILE;
}

/** `SYTUI_CONSOLE=1`: `sytui console` and its sister commands can read this app. */
export function consoleSetting(): boolean {
  return process.env.SYTUI_CONSOLE === "1";
}
