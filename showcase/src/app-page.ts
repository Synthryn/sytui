import type { ReactElement } from "react";
import type { Clipboard } from "./page.tsx";
import type { ThemeMode, TokenName, TokenSet } from "./theme.ts";

/** What the showcase gives a page that is an app screen instead of a component's documentation. */
export interface AppPageProps {
  readonly mode: ThemeMode;
  /** The tokens of the active mode. */
  readonly tokens: TokenSet;
  readonly setToken: (name: TokenName, value: string) => void;
  readonly resetTokens: () => void;
  readonly clipboard?: Clipboard | undefined;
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
