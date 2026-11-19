/**
 * The only module of the package that reads `process.env`. Every variable the runtime honours is
 * listed here; `docs/reference/environment-notes.json` documents the user-facing ones and `pnpm run docs:reference:check` fails when a read variable has no entry.
 */

/** A snapshot-shaped view of an environment, as a config layer or a child process receives it. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** The live process environment. */
export function processEnvironment(): Environment {
  return process.env;
}

/** The value of one variable, or `undefined` when it is unset. */
export function environmentValue(name: string): string | undefined {
  return process.env[name];
}

/** Whether a variable is set to a non-empty value. */
export function environmentSet(name: string): boolean {
  return (process.env[name] ?? "") !== "";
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

// The log setting each running app's configuration chose, by app id. Logging is process-wide
// (one native logger, one file per process), so the earliest running app's setting decides,
// as it does natively; an app leaving removes only its own entry.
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

/** `SYTUI_PROFILE`: `1`, `0` or a frame budget in milliseconds. */
export function profileSetting(): string | undefined {
  return process.env.SYTUI_PROFILE;
}
