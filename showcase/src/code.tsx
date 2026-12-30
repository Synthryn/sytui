import type { ReactElement } from "react";
import { CodeBlock } from "@synthryn/sytui";
import { CopyButton, Panel, PanelHead, type Clipboard } from "./chrome.tsx";

/** Sample code in the library's own block, so samples are coloured like the CodeBlock page. */
export function Code({ source }: { source: string }): ReactElement {
  return <CodeBlock code={source} language="tsx" wrap className="min-w-0" />;
}

/** A named file of code: its name and the copy button in a bar of their own, so neither touches a line. */
export function CodePanel(props: {
  source: string;
  title: string;
  clipboard: Clipboard | undefined;
}): ReactElement {
  return (
    <Panel>
      <PanelHead title={props.title}>
        <CopyButton
          text={props.source}
          label={`Copy ${props.title} source`}
          clipboard={props.clipboard}
        />
      </PanelHead>
      <div className="flex flex-col px-4 py-4">
        <Code source={props.source} />
      </div>
    </Panel>
  );
}
