import type {
  SytuiEnvironment,
  SytuiNotificationRoute,
  SytuiNotificationSetting,
  SytuiNotify,
  SytuiNotifyOptions,
  SytuiNotifyReceipt,
} from "../capabilities.ts";
import {
  encodeNotification,
  screenSafe,
  MAX_NOTIFICATION_BODY,
  MAX_NOTIFICATION_TITLE,
  passthroughFor,
  wrapForMultiplexer,
} from "./sequences.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";
import type { TerminalFocus } from "../runtime/terminal-focus.ts";

type Refusal = Extract<SytuiNotifyReceipt, { readonly emitted: false }>;

function refused(reason: Refusal["reason"], message: string): Refusal {
  return Object.freeze({ emitted: false, reason, message });
}

/** Notifications for an app without a physical native terminal. */
export const UNAVAILABLE_NOTIFY: SytuiNotify = () =>
  Promise.resolve(refused("unavailable", "notifications need a native physical terminal"));

let notificationCounter = 0;

const BELL = 0x07;
const BELL_INTERVAL_MS = 1000;

function invalidFields(options: SytuiNotifyOptions): string | null {
  if (typeof options.title !== "string" || options.title.trim() === "") {
    return "a notification needs a non-empty title";
  }
  if (options.title.length > MAX_NOTIFICATION_TITLE) {
    return `a notification title is at most ${MAX_NOTIFICATION_TITLE} characters`;
  }
  if ((options.body?.length ?? 0) > MAX_NOTIFICATION_BODY) {
    return `a notification body is at most ${MAX_NOTIFICATION_BODY} characters`;
  }
  return null;
}

/** The route a call takes, or why it sends nothing. */
function routeFor(
  setting: Exclude<SytuiNotificationSetting, "off">,
  audible: boolean,
  detected: SytuiEnvironment,
): SytuiNotificationRoute | Refusal {
  let route = setting === "auto" ? detected.notifications.value : setting;
  if (route === "none" && audible) route = "bell";
  if (route === "none") {
    return refused(
      "unsupported",
      `the ${detected.terminal.value} terminal has no notification sequence`,
    );
  }
  if (route === "bell" && !audible) return refused("disabled", "the bell is off");
  return route;
}

function sequenceFor(
  route: Exclude<SytuiNotificationRoute, "bell">,
  options: SytuiNotifyOptions,
  detected: SytuiEnvironment,
): Uint8Array {
  notificationCounter += 1;
  // Screen parses the text also when nothing is wrapped (under Mosh).
  // Kitty takes its text as base64, so there nothing has to be replaced.
  const screen = detected.multiplexer.value === "screen";
  const replace = screen && route !== "osc99";
  return encodeNotification(
    route,
    {
      title: replace ? screenSafe(options.title) : options.title,
      body: replace ? screenSafe(options.body ?? "") : (options.body ?? ""),
      urgency: options.urgency ?? "normal",
      always: options.always === true,
      // An empty id would not join the parts of one notification, nor match a later update.
      id: options.id || `sytui-${notificationCounter}`,
      appName: options.appName,
    },
    screen ? "\x07" : undefined,
    screen,
  );
}

/**
 * Notifications through the bridge's current native session, on the route the setting selects:
 * `route` of the call, `auto` by default, which follows the detected terminal.
 */
export function nativeNotify(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
  focus: TerminalFocus,
): SytuiNotify {
  let lastBell = -BELL_INTERVAL_MS;
  return async (options) => {
    const setting = options.route ?? "auto";
    if (setting === "off") return refused("disabled", "notifications are off");
    const invalid = invalidFields(options);
    if (invalid !== null) return refused("invalid", invalid);
    if (options.always !== true && (focus.focused ?? focus.typedRecently())) {
      return refused("focused", "the terminal window has the focus");
    }
    const detected = environment();
    const audible = options.bell !== false;
    const route = routeFor(setting, audible, detected);
    if (typeof route !== "string") return route;
    const wrap = route === "bell" ? null : passthroughFor(detected);
    // Also beside a sequence that may not arrive: Windows Terminal shows one only when a setting
    // is on, tmux drops it unless `allow-passthrough` is on, and a terminal nobody has checked may
    // not read OSC 777 at all. None of this can be read from here.
    const unchecked = route === "osc777" && detected.notifications.confidence === "unknown";
    const rings =
      audible &&
      (route === "bell" ||
        wrap === "tmux" ||
        unchecked ||
        detected.terminal.value === "windows-terminal") &&
      performance.now() - lastBell >= BELL_INTERVAL_MS;
    if (route === "bell" && !rings) return refused("rate-limited", "the bell rang a moment ago");
    let sequence: Uint8Array =
      route === "bell"
        ? new Uint8Array()
        : wrapForMultiplexer(sequenceFor(route, options, detected), wrap);
    // The bell stays outside the envelope, so the multiplexer itself hears it.
    if (rings) {
      lastBell = performance.now();
      sequence = Buffer.concat([sequence, Uint8Array.of(BELL)]);
    }
    const outcome = await writeSequence(bridge, sequence);
    if (outcome.written) {
      return Object.freeze({
        emitted: true,
        route,
        wrap,
        bell: rings,
        acceptance: "unconfirmed",
      });
    }
    return refused(outcome.available ? "failed" : "unavailable", outcome.message);
  };
}
