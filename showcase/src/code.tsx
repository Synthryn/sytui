import { useMemo, type ReactElement } from "react";
import { wrapCode, type CodeToken } from "./highlight.ts";
import { CopyButton, Panel, PanelHead, type Clipboard } from "./chrome.tsx";

export const CODE_COLOR: Readonly<Record<CodeToken["kind"], string>> = {
  plain: "text-foreground",
  keyword: "text-pink-800 dark:text-pink-300",
  string: "text-emerald-800 dark:text-emerald-300",
  tag: "text-indigo-800 dark:text-indigo-300",
  number: "text-sky-800 dark:text-sky-300",
  comment: "text-muted-foreground",
};

/** Coloured code, folded to `width` columns. */
export function Code({ source, width }: { source: string; width: number }): ReactElement {
  const rows = useMemo(
    () => source.split("\n").flatMap((line) => (line === "" ? [[]] : wrapCode(line, width))),
    [source, width],
  );
  return (
    <div className="flex flex-col min-w-0 overflow-hidden">
      {rows.map((tokens, row) => (
        <div key={row} className="flex flex-row">
          {tokens.length === 0 ? (
            <span className="font-mono"> </span>
          ) : (
            tokens.map((token, at) => (
              <span key={at} className={`font-mono whitespace-pre ${CODE_COLOR[token.kind]}`}>
                {token.text}
              </span>
            ))
          )}
        </div>
      ))}
    </div>
  );
}

/** A named file of code: its name and the copy button in a bar of their own, so neither touches a line. */
export function CodePanel(props: {
  source: string;
  title: string;
  width: number;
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
        <Code source={props.source} width={props.width - 4} />
      </div>
    </Panel>
  );
}
