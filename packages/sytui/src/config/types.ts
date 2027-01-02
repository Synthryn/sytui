import type { SytuiColorDepth, SytuiTheme } from "../public-types.ts";
import type { SytuiMouseCapturePolicy } from "../facade-types.ts";
import type { LogLevel } from "../core/logging.ts";
import type { SytuiMultiplexer, SytuiNotificationSetting } from "../react/index.ts";

/** Diagnostic logging; `SYTUI_LOG=<level>[,file=<path>]` overrides it for one run. */
export interface SytuiLoggingConfig {
  /** Minimum level written; `off` (the default) writes nothing. */
  readonly level?: LogLevel | "off";
  /** JSON-lines destination; defaults to `sytui-<pid>.jsonl` in the user's state directory (the temp directory if that cannot be made). */
  readonly file?: string;
}

/** Developer profiling; `SYTUI_PROFILE` overrides it for one run. */
export interface SytuiProfileConfig {
  /** An object enables profiling unless this is `false`. */
  readonly enabled?: boolean;
  /** Frames slower than this many milliseconds are reported. Default: `frameBudgetMs` (16). */
  readonly budgetMs?: number;
  /** Chord that toggles the on-screen frame-time overlay, such as `ctrl+shift+p`. Default `f12`. */
  readonly overlayKey?: string;
  /** JSON-lines file for the profile records. Default: the logging file. */
  readonly file?: string;
}

/** `auto` follows the background colour the terminal reports. */
export type SytuiColorSchemePreference = "auto" | "dark" | "light";

export type SytuiRendererPreference = "auto" | "kitty" | "cell";

/** The font that draws text over Kitty graphics: SyTUI's own or the terminal's. */
export type SytuiTextFont = "pixel" | "terminal";

/** What layout counts in where pixels draw text: terminal cells or fractions of a device pixel. */
export type SytuiLayoutGrid = "cells" | "pixels";

/**
 * Project configuration: `sytui.config.ts|mts|js|mjs` default-exports this,
 * and `run(app, config)` accepts the same keys. Precedence per setting is the
 * `run()` argument, then the `SYTUI_*` environment, then the file, then defaults.
 * Terminal standards (`NO_COLOR`, `TERM`, `COLORTERM`) are respected; an explicit colour depth
 * outranks `NO_COLOR`.
 */
export interface SytuiConfig {
  readonly theme?: SytuiTheme;
  readonly logging?: SytuiLoggingConfig;
  /** `true` or an object enables developer profiling. */
  readonly profile?: boolean | SytuiProfileConfig;
  /** Fail on unsupported utility tokens instead of dropping them with a development warning. */
  readonly strictUtilities?: boolean;
  /** `SYTUI_RENDERER` overrides it for one run. `kitty` also opts in to Kitty graphics behind tmux. Default `auto`. */
  readonly renderer?: SytuiRendererPreference;
  /**
   * Which font draws text where Kitty graphics show pixel surfaces. `pixel` (default) may draw
   * display typography and proportional text with SyTUI's own fonts; `terminal` draws every glyph
   * with the terminal's font as cell text: bold and italic become cell attributes, font sizes are
   * ignored, and boxes, borders, rounded corners, images and blur stay pixels. It also sends far
   * fewer bytes over a slow link. `SYTUI_TEXT` overrides it for one run.
   */
  readonly text?: SytuiTextFont;
  /**
   * What layout counts in where Kitty graphics draw text as pixels. `cells` (default) rounds every
   * box to whole terminal cells; `pixels` places boxes at their CSS pixels, so a gap of 2 px is
   * 2 px. Input fields keep their text on whole cells, a line keeps whole rows, and pointer events
   * stay in cells. Elsewhere, and with `text: "terminal"`, layout is always in cells.
   * `SYTUI_LAYOUT` overrides it for one run.
   */
  readonly layout?: SytuiLayoutGrid;
  /** Cap the colour depth the terminal reports; a depth with colour outranks `NO_COLOR`. */
  readonly colorDepth?: SytuiColorDepth;
  /**
   * Which scheme `dark:` utilities and the default theme use. `auto` (default) follows the
   * terminal's background, also when it changes while the app runs, and is dark until the terminal
   * reports one; `dark` and `light` fix it.
   */
  readonly colorScheme?: SytuiColorSchemePreference;
  /** Target milliseconds per frame. Default 16. */
  readonly frameBudgetMs?: number;
  /** Physical mouse reporting policy. Default `auto`. */
  readonly mouse?: SytuiMouseCapturePolicy;
  /**
   * BCP 47 locale (`"de-DE"`) that components format and navigate for, as `I18nProvider` does for a
   * subtree; `SYTUI_LOCALE` overrides it for one run. Default: the terminal environment's
   * `LC_ALL`, `LC_MESSAGES` or `LANG`, else `en-US`.
   */
  readonly locale?: string;
  /**
   * Copy the selection to the clipboard (OSC 52) when a pointer selection ends. `auto` skips the
   * hosts in `copyHosts`, which already copy. Default `auto`.
   */
  readonly copyOnSelect?: boolean | "auto";
  /** The multiplexers and hosts that copy a selection themselves, so `copyOnSelect: "auto"` leaves it to them. Default `rex`, `herdr`. */
  readonly copyHosts?: readonly SytuiMultiplexer[];
  /** The notification sequence `notify` uses: `auto` follows the detected terminal, `off` emits nothing. Default `auto`. */
  readonly notifications?: SytuiNotificationSetting;
  /** Whether `notify` may ring the terminal bell. Default true. */
  readonly bell?: boolean;
  /**
   * Whether a press on a `Link`, `<a href>` or Markdown link without its own handler opens a web
   * or mail address on this machine. That includes links in text written by others. Default true;
   * an app that is not on the terminal of the process opens none.
   */
  readonly openLinks?: boolean;
  /**
   * Write `href` text as OSC 8 hyperlinks. `auto` enables them for terminals known to support
   * them (Kitty, Ghostty, WezTerm, iTerm2, VTE 0.50+, foot, Windows Terminal, Konsole, and tmux
   * 3.4+ or Zellij hosting one of those); `true` and `false` force them on and off. Default `auto`.
   */
  readonly hyperlinks?: boolean | "auto";
}

/** Every setting after merging; `theme` and `colorDepth` stay absent when nobody set them. */
export interface SytuiResolvedConfig {
  readonly theme?: SytuiTheme;
  readonly logging: { readonly level: LogLevel | "off"; readonly file?: string };
  readonly profile: {
    readonly enabled: boolean;
    readonly budgetMs: number;
    readonly overlayKey: string;
    readonly file?: string;
  };
  readonly strictUtilities: boolean;
  readonly renderer: SytuiRendererPreference;
  readonly text: SytuiTextFont;
  readonly layout: SytuiLayoutGrid;
  readonly colorDepth?: SytuiColorDepth;
  readonly colorScheme: SytuiColorSchemePreference;
  readonly frameBudgetMs: number;
  readonly mouse: SytuiMouseCapturePolicy;
  readonly locale: string;
  readonly copyOnSelect: boolean | "auto";
  readonly copyHosts: readonly SytuiMultiplexer[];
  readonly notifications: SytuiNotificationSetting;
  readonly bell: boolean;
  readonly openLinks: boolean;
  readonly hyperlinks: boolean | "auto";
}
