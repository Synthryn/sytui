import { readFileSync } from "node:fs";
import { useState, type ReactElement } from "react";
import { CodeBlock, Section, type Clipboard } from "./page.tsx";

/** The source of one application page, read from the `src` file the package ships beside `dist`. */
export function Source(props: {
  file: string;
  name: string;
  clipboard?: Clipboard | undefined;
}): ReactElement {
  const [source] = useState(() =>
    readFileSync(new URL(`../src/${props.file}`, import.meta.url), "utf8").trimEnd(),
  );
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
