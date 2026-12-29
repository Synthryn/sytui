// Motion, contrast and scheme preferences: the SYTUI_* switches, then the desktop's settings.
import { execFile } from "node:child_process";
import type { Environment } from "./env.ts";

export interface Preferences {
  readonly reducedMotion?: boolean;
  readonly contrast?: "more" | "less" | "no-preference";
  readonly colorScheme?: "dark" | "light";
  /** Draw borders, markers and icons with ASCII, which a screen reader can say. */
  readonly ascii?: boolean;
}

/** Makes the caller's own error for a switch with a wrong value. */
export type InvalidPreference = (name: string, expected: string) => Error;

/**
 * The `SYTUI_REDUCED_MOTION`, `SYTUI_CONTRAST`, `SYTUI_COLOR_SCHEME` and `SYTUI_SCREEN_READER`
 * switches. A screen reader reads only terminal text, so its switch also stops animations and
 * draws with ASCII.
 */
export function environmentPreferences(env: Environment, invalid: InvalidPreference): Preferences {
  const choice = <const Value extends string>(
    name: string,
    value: string | undefined,
    allowed: readonly Value[],
  ): Value | undefined => {
    if (value === undefined || value === "") return undefined;
    const found = allowed.find((candidate) => candidate === value);
    if (found === undefined)
      throw invalid(name, `expected one of ${allowed.map((v) => `"${v}"`).join(", ")}`);
    return found;
  };
  const motion = choice("SYTUI_REDUCED_MOTION", env.SYTUI_REDUCED_MOTION, [
    "1",
    "0",
    "true",
    "false",
  ]);
  const contrast = choice("SYTUI_CONTRAST", env.SYTUI_CONTRAST, ["more", "less", "no-preference"]);
  const colorScheme = choice("SYTUI_COLOR_SCHEME", env.SYTUI_COLOR_SCHEME, ["dark", "light"]);
  const reader = choice("SYTUI_SCREEN_READER", env.SYTUI_SCREEN_READER, [
    "1",
    "0",
    "true",
    "false",
  ]);
  return {
    ...(motion === undefined ? {} : { reducedMotion: motion === "1" || motion === "true" }),
    ...(contrast === undefined ? {} : { contrast }),
    ...(colorScheme === undefined ? {} : { colorScheme }),
    ...(reader === "1" || reader === "true" ? { ascii: true, reducedMotion: true } : {}),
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
    // The two "Show animations" and "Contrast themes" switches, as the desktop reports them.
    const answer = await run("powershell.exe", [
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
