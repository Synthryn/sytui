import type { ReactElement } from "react";
import type { SytuiEnvironment, SytuiNotify } from "@synthryn/sytui";
import type { Clipboard } from "./page.tsx";
import type { ThemeMode, TokenName, TokenSet } from "./theme.ts";

/** What the showcase gives a page that is an app screen instead of a component's documentation. */
export interface AppPageProps {
  readonly mode: ThemeMode;
  readonly setMode: (mode: ThemeMode) => void;
  /** The tokens of the active mode. */
  readonly tokens: TokenSet;
  readonly setToken: (name: TokenName, value: string) => void;
  readonly resetTokens: () => void;
  readonly clipboard?: Clipboard | undefined;
  /** Opens another page by its slug. */
  readonly open: (slug: string) => void;
  /** The detected terminal environment; detected from the process environment when absent. */
  readonly environment?: SytuiEnvironment | undefined;
  /** Sends a desktop notification; absent without a terminal. */
  readonly notify?: SytuiNotify | undefined;
}

/** A showcase page outside the component registry: a tool or a workflow screen. */
export interface AppPage {
  readonly name: string;
  readonly slug: string;
  readonly group: "Start" | "Tools" | "Workflows";
  /** One sentence shown under the title. */
  readonly description: string;
  /** The file under `src` shown in the "Source" panel; the start page has none. */
  readonly file?: string;
  readonly Page: (props: AppPageProps) => ReactElement;
}

/** The columns a terminal this wide leaves for a page without the component list: the margins and the scroll bar. */
export const pageWidth = (columns: number): number => Math.min(132, columns - 6);

/** A window this low shows an app screen without the sentence under its title. */
export const isLow = (rows: number): boolean => rows < 28;

/** Rows an app screen may fill: the terminal less the bar, the page title and tabs, and the footer. */
export const screenRows = (rows: number): number =>
  isLow(rows) ? Math.max(8, rows - 12) : rows - 16;
