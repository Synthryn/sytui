import { readFileSync } from "node:fs";
import { useState, type ReactElement } from "react";
import { CodeBlock, Section, type Clipboard } from "./page.tsx";

/** Pages sit beside this module in `src`; the build copies them to `source` in `dist`. */
const PAGES = new URL(import.meta.url.endsWith(".tsx") ? "./" : "./source/", import.meta.url);

/** The source of one application page. */
export function Source(props: {
  file: string;
  name: string;
  clipboard?: Clipboard | undefined;
}): ReactElement {
  const [source] = useState(() => readFileSync(new URL(props.file, PAGES), "utf8").trimEnd());
  return (
    <Section title="Source">
      <CodeBlock
        source={source}
        title={props.name}
        {...(props.clipboard === undefined ? {} : { clipboard: props.clipboard })}
      />
    </Section>
  );
}
