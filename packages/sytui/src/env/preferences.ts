// Motion, contrast and scheme preferences: the SYTUI_* switches, then the desktop's settings.
import { execFile } from "node:child_process";
import type { Environment } from "./env.ts";
import { POWERSHELL, windowsProgram } from "./windows-program.ts";

export interface Preferences {
  readonly reducedMotion?: boolean;
  readonly contrast?: "more" | "less" | "no-preference";
  readonly colorScheme?: "dark" | "light";
  /** Draw borders, markers and icons with ASCII, which a screen reader can say. */
  readonly ascii?: boolean;
}

/** Makes the caller's own error for a switch with a wrong value. */
export type InvalidPreference = (name: string, expected: string) => Error;

/** The value of an environment switch with a fixed set of values; unset and empty are absent. */
function choice<const Value extends string>(
  name: string,
  value: string | undefined,
  allowed: readonly Value[],
  invalid: InvalidPreference,
): Value | undefined {
  if (value === undefined || value === "") return undefined;
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined)
    throw invalid(name, `expected one of ${allowed.map((v) => `"${v}"`).join(", ")}`);
  return found;
}

const SWITCH_VALUES = ["1", "0", "true", "false"] as const;

/** An on/off switch such as `SYTUI_SCREEN_READER`; undefined when unset. */
export function environmentSwitch(
  env: Environment,
  name: string,
  invalid: InvalidPreference,
): boolean | undefined {
  const value = choice(name, env[name], SWITCH_VALUES, invalid);
  return value === undefined ? undefined : value === "1" || value === "true";
}

/**
 * The `SYTUI_REDUCED_MOTION`, `SYTUI_CONTRAST`, `SYTUI_COLOR_SCHEME` and `SYTUI_SCREEN_READER`
 * switches. A screen reader reads only terminal text, so its switch also stops animations and
 * draws with ASCII.
 */
export function environmentPreferences(env: Environment, invalid: InvalidPreference): Preferences {
  const motion = environmentSwitch(env, "SYTUI_REDUCED_MOTION", invalid);
  const contrast = choice(
    "SYTUI_CONTRAST",
    env.SYTUI_CONTRAST,
    ["more", "less", "no-preference"],
    invalid,
  );
  const colorScheme = choice(
    "SYTUI_COLOR_SCHEME",
    env.SYTUI_COLOR_SCHEME,
    ["dark", "light"],
    invalid,
  );
  const reader = environmentSwitch(env, "SYTUI_SCREEN_READER", invalid);
  return {
    ...(motion === undefined ? {} : { reducedMotion: motion }),
    ...(contrast === undefined ? {} : { contrast }),
    ...(colorScheme === undefined ? {} : { colorScheme }),
    ...(reader === true ? { ascii: true, reducedMotion: true } : {}),
  };
}

let known: Preferences = {};
let lookup: Promise<Preferences> | undefined;

/** What the desktop answered so far; empty until a lookup finishes. */
export function systemPreferences(): Preferences {
  return known;
}

/** Run one command and give its trimmed output, or `""` when the system has no answer. */
export type PreferenceQuery = (command: string, args: readonly string[]) => Promise<string>;

const query: PreferenceQuery = (command, args) => {
  const { promise, resolve } = Promise.withResolvers<string>();
  const child = execFile(command, args, { timeout: 2000 }, (error, stdout) => {
    resolve(error === null ? stdout.trim() : "");
  });
  // The lookup never keeps a finished app alive.
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr])
    if (stream !== null && "unref" in stream && typeof stream.unref === "function")
      Reflect.apply(stream.unref, stream, []);
  return promise;
};

export async function querySystemPreferences(
  platform: NodeJS.Platform,
  run: PreferenceQuery,
): Promise<Preferences> {
  let reduced = false;
  let more = false;
  if (platform === "darwin") {
    const [motion, contrast] = await Promise.all(
      ["reduceMotion", "increaseContrast"].map((key) =>
        run("/usr/bin/defaults", ["read", "com.apple.universalaccess", key]),
      ),
    );
    reduced = motion === "1";
    more = contrast === "1";
  } else if (platform === "linux") {
    const read = (schema: string, key: string): Promise<string> =>
      run("gsettings", ["get", `org.gnome.desktop.${schema}`, key]);
    const [animations, contrast] = await Promise.all([
      read("interface", "enable-animations"),
      read("a11y.interface", "high-contrast"),
    ]);
    reduced = animations === "false";
    more = contrast === "true";
  } else if (platform === "win32") {
    const powerShell = windowsProgram(POWERSHELL);
    if (powerShell === null) return {};
    // The two "Show animations" and "Contrast themes" switches, as the desktop reports them.
    const answer = await run(powerShell, [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      'Add-Type -AssemblyName PresentationFramework; $p=[System.Windows.SystemParameters]; "$($p::ClientAreaAnimation) $($p::HighContrast)"',
    ]);
    const [animations, contrast] = answer.split(/\s+/u);
    reduced = animations === "False";
    more = contrast === "True";
  }
  return { ...(reduced ? { reducedMotion: true } : {}), ...(more ? { contrast: "more" } : {}) };
}

/**
 * Ask the desktop once per process. Only for a local terminal: over SSH the settings of the
 * remote machine say nothing about the person looking.
 */
export function lookupSystemPreferences(env: Environment): Promise<Preferences> {
  if (!process.stdout.isTTY || (env.SSH_CONNECTION ?? "") !== "") return Promise.resolve(known);
  lookup ??= querySystemPreferences(process.platform, query).then((found) => (known = found));
  return lookup;
}

/**
 * Whether the locale lets the terminal show Unicode. The first of `LC_ALL`, `LC_CTYPE` and `LANG`
 * that is set declares it: another character set, `C` and `POSIX` do not; no locale at all does.
 */
export function localeShowsUnicode(env: Readonly<Record<string, string | undefined>>): boolean {
  const locale = env["LC_ALL"] || env["LC_CTYPE"] || env["LANG"] || "";
  const [name = ""] = locale.split("@", 1);
  const charset = name.includes(".") ? name.slice(name.indexOf(".") + 1) : null;
  if (charset === null) return name !== "C" && name !== "POSIX";
  return /^utf-?8$/iu.test(charset);
}
