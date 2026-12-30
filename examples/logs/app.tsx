// A log viewer: a long list that stays cheap (only rows near the viewport are mounted), a text
// filter, and switches for errors only and following. Lines are a prop, so tests pass a fixed set.
import { type ReactElement, useState } from "react";
import { Input, Switch, TextField, VirtualFeed } from "@synthryn/sytui";
import type { LogLine } from "./lines.js";

const TONE: Readonly<Record<LogLine["level"], string>> = {
  info: "text-muted-foreground",
  warn: "text-primary",
  error: "text-destructive font-bold",
};

export function LogViewer({ lines }: { readonly lines: readonly LogLine[] }): ReactElement {
  const [filter, setFilter] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [follow, setFollow] = useState(true);
  const needle = filter.trim().toLowerCase();
  const shown = lines.filter(
    (line) =>
      (!errorsOnly || line.level === "error") &&
      (needle === "" || `${line.level} ${line.text}`.toLowerCase().includes(needle)),
  );

  return (
    <div className="flex flex-col h-full w-full gap-1 p-1 bg-background text-foreground">
      <div className="flex flex-row gap-2 items-center">
        <span className="font-bold text-primary">Logs</span>
        <TextField
          aria-label="Filter"
          value={filter}
          onChange={setFilter}
          autoFocus
          className="flex-1 min-w-0"
        >
          <Input placeholder="Filter text" />
        </TextField>
      </div>
      <div className="flex flex-row gap-2">
        <Switch isSelected={errorsOnly} onChange={setErrorsOnly}>
          errors only
        </Switch>
        <Switch isSelected={follow} onChange={setFollow}>
          follow
        </Switch>
      </div>
      <VirtualFeed
        aria-label="Log lines"
        items={shown}
        getKey={(line) => line.id}
        followTail={follow}
        estimatedItemHeight={1}
        className="flex flex-col flex-1 border border-border px-1"
        renderItem={(line) => (
          <div className="flex flex-row gap-1">
            <span className={`w-[5ch] ${TONE[line.level]}`}>{line.level}</span>
            <span className={TONE[line.level]}>{line.text}</span>
          </div>
        )}
      />
      <span className="text-muted-foreground">
        {`${String(shown.length)} of ${String(lines.length)} lines`}
      </span>
    </div>
  );
}
