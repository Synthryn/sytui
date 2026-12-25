import type { ReactElement } from "react";
import { Link } from "@synthryn/sytui";
import type { AppPage, AppPageProps } from "./app-page.ts";
import { APP_PAGES } from "./pages.tsx";
import { Section } from "./page.tsx";

const INSTALL = "npm i @synthryn/sytui react";

const KEYS: readonly (readonly [string, string])[] = [
  ["Tab", "moves between the search field, the sidebar and the page"],
  ["/", "from the sidebar, searches; ↑↓ choose a result and Enter opens it"],
  ["Ctrl+C", "quits"],
];

function Start(props: AppPageProps): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <Section title="Install">
        <div className="flex flex-col bg-card rounded-lg px-2 py-1">
          <span className="font-mono whitespace-pre-wrap text-foreground">{INSTALL}</span>
        </div>
      </Section>
      <Section title="Keys">
        {KEYS.map(([key, action]) => (
          <div key={key} className="flex flex-row gap-2">
            <span className="w-[8ch] shrink-0 font-bold text-foreground">{key}</span>
            <span className="flex-1 min-w-0 whitespace-normal text-muted-foreground">{action}</span>
          </div>
        ))}
      </Section>
      <Section title="Applications">
        {APP_PAGES.map((page) => (
          <div key={page.slug} className="flex flex-col">
            <Link
              aria-label={`Open ${page.name}`}
              onPress={() => props.open(page.slug)}
              className="text-foreground underline"
            >
              {page.name}
            </Link>
            <span className="whitespace-normal text-muted-foreground">{page.description}</span>
          </div>
        ))}
      </Section>
    </div>
  );
}

export const START_PAGE: AppPage = {
  name: "Start here",
  slug: "start",
  group: "Start",
  description: "SyTUI is a React component library for terminal applications.",
  Page: Start,
};
