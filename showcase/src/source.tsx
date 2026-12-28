import { readFileSync } from "node:fs";
import { useState, type ReactElement } from "react";
import { useLook, type Clipboard } from "./chrome.tsx";
import { CodePanel } from "./code.tsx";
import { Section } from "./page.tsx";

/** Pages sit beside this module in `src`; the build copies them to `source` in `dist`. */
const PAGES = new URL(import.meta.url.endsWith(".tsx") ? "./" : "./source/", import.meta.url);

/** The source of one application page. */
export function Source(props: {
  file: string;
  name: string;
  clipboard?: Clipboard | undefined;
}): ReactElement {
  const [source] = useState(() => readFileSync(new URL(props.file, PAGES), "utf8").trimEnd());
  const { width } = useLook();
  return (
    <Section title="Source">
      <CodePanel source={source} title={props.file} width={width} clipboard={props.clipboard} />
    </Section>
  );
}
