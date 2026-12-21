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
  /** The detected terminal environment; detected from the process environment when absent. */
  readonly environment?: SytuiEnvironment | undefined;
  /** Sends a desktop notification; absent without a terminal. */
  readonly notify?: SytuiNotify | undefined;
}

/** A showcase page outside the component registry: a tool or a workflow screen. */
export interface AppPage {
  readonly name: string;
  readonly slug: string;
  readonly group: "Tools" | "Workflows";
  /** One sentence shown under the title. */
  readonly description: string;
  readonly Page: (props: AppPageProps) => ReactElement;
}

/** The columns a terminal this wide leaves for a page: the sidebar (from 90 columns), the card and its padding. */
export const pageWidth = (columns: number): number => columns - (columns < 90 ? 0 : 28) - 14;

/** Rows an app screen may fill: the terminal less the header, the page title and description, the card and the legend. */
export const screenRows = (rows: number): number => Math.max(8, rows - 13);
