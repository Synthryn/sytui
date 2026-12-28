import type {
  SytuiEnvironment,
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
import { terminalFocus } from "../runtime/terminal-focus.ts";

type Refusal = Extract<SytuiNotifyReceipt, { readonly emitted: false }>;

function refused(reason: Refusal["reason"], message: string): Refusal {
  return Object.freeze({ emitted: false, reason, message });
}

/** Notifications for an app without a physical native terminal. */
export const UNAVAILABLE_NOTIFY: SytuiNotify = () =>
  Promise.resolve(refused("unavailable", "notifications need a native physical terminal"));

let notificationCounter = 0;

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

/**
 * Notifications through the bridge's current native session, on the route the setting selects:
 * `route` of the call, `auto` by default, which follows the detected terminal.
 */
export function nativeNotify(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
): SytuiNotify {
  return async (options) => {
    const setting = options.route ?? "auto";
    if (setting === "off") return refused("disabled", "notifications are off");
    const invalid = invalidFields(options);
    if (invalid !== null) return refused("invalid", invalid);
    if (options.always !== true && terminalFocus() === true) {
      return refused("focused", "the terminal window has the focus");
    }
    const detected = environment();
    const route = setting === "auto" ? detected.notifications.value : setting;
    if (route === "none") {
      return refused(
        "unsupported",
        `the ${detected.terminal.value} terminal has no notification sequence`,
      );
    }
    notificationCounter += 1;
    const wrap = passthroughFor(detected);
    // Screen parses the text also when nothing is wrapped (under Mosh).
    const screen = detected.multiplexer.value === "screen";
    const sequence = wrapForMultiplexer(
      encodeNotification(route, {
        title: screen ? screenSafe(options.title) : options.title,
        body: screen ? screenSafe(options.body ?? "") : (options.body ?? ""),
        urgency: options.urgency ?? "normal",
        id: options.id ?? `sytui-${notificationCounter}`,
      }),
      wrap,
    );
    const outcome = await writeSequence(bridge, sequence);
    if (outcome.written) {
      return Object.freeze({ emitted: true, route, wrap, acceptance: "unconfirmed" });
    }
    return refused(outcome.available ? "failed" : "unavailable", outcome.message);
  };
}
