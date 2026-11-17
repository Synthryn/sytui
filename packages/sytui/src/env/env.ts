/**
 * The only module of the package that reads `process.env`. Every variable the runtime honours is
 * listed here; `docs/api.md` documents the user-facing ones.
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
    return descriptor !== undefined && "value" in descriptor
      ? descriptor.value
      : undefined;
  } catch {
    return undefined;
  }
}

interface RunSettings {
  renderer?: string;
  log?: string;
}

// The settings a run resolved from its config file; they win over the variables for that run.
const runSettings: RunSettings = {};

/** `SYTUI_RENDERER` (`auto`, `cell` or `kitty`), unless the running app's configuration chose one. */
export function rendererSetting(): string | undefined {
  return runSettings.renderer ?? process.env.SYTUI_RENDERER;
}

/** `SYTUI_LOG` (`<level>[,file=<path>]`), unless the running app's configuration chose one. */
export function logSetting(): string | undefined {
  return runSettings.log ?? process.env.SYTUI_LOG;
}

/** `SYTUI_PROFILE`: `1`, `0` or a frame budget in milliseconds. */
export function profileSetting(): string | undefined {
  return process.env.SYTUI_PROFILE;
}

/** Apply the renderer and log settings of one run; the returned function restores the previous ones. */
export function overrideRunSettings(next: RunSettings): () => void {
  const previous = { ...runSettings };
  if (next.renderer !== undefined) runSettings.renderer = next.renderer;
  if (next.log !== undefined) runSettings.log = next.log;
  return () => {
    delete runSettings.renderer;
    delete runSettings.log;
    Object.assign(runSettings, previous);
  };
}
