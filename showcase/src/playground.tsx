import { useState, type ReactElement } from "react";
import { Switch } from "@synthryn/sytui";
import type { StateAxes, StateProps } from "./docs/shared/axes.ts";
import {
  Hairline,
  Panel,
  Segments,
  CopyButton,
  useLook,
  STAGE,
  type Clipboard,
} from "./chrome.tsx";
import { Code } from "./code.tsx";

const SPLIT_FROM = 100;
/** Columns of the controls beside the stage: four choices on one line. */

/** One live specimen, a control for every axis, and the code that makes it. */
export function Playground(props: {
  axes: StateAxes;
  name: string;
  clipboard: Clipboard | undefined;
  /** For a second playground on one page; the page's own is "Example". */
  label?: string;
}): ReactElement {
  const { axes } = props;
  const { pixels, width } = useLook();
  const [row, setRow] = useState(axes.rows[0]?.id ?? "");
  const [size, setSize] = useState("default");
  const [on, setOn] = useState<Readonly<Record<string, boolean>>>({});
  const [open, setOpen] = useState(false);
  const held = axes.opens === true ? { isOpen: open, onOpenChange: setOpen } : {};
  const flags = axes.states.filter((state) => state.kind === "prop");
  let set: StateProps = {};
  for (const flag of flags) if (on[flag.id] === true) set = { ...set, ...flag.props };
  const at = { row, size };
  const rest = axes.states[0];
  const specimen =
    rest === undefined
      ? null
      : axes.stage === undefined
        ? axes.render({ ...at, state: { ...rest, props: set } })
        : axes.stage({ ...at, state: rest }, set, held);
  const code = axes.code(at, set);
  const split = width >= SPLIT_FROM;
  const controls =
    axes.rows.length > 1 || axes.sizes.length > 1 || flags.length > 0 || axes.opens === true;
  const label = pixels ? "text-xs text-muted-foreground" : "text-muted-foreground";
  return (
    <Panel label={props.label ?? "Example"} className="overflow-hidden">
      <div className={`flex ${split ? "flex-row" : "flex-col"}`}>
        <div className="flex flex-col flex-1 min-w-0">
          <div
            className={`flex flex-col flex-1 justify-center min-h-[8lh] px-4 py-4 ${pixels ? "m-1 rounded-lg" : ""} ${STAGE}`}
          >
            {/* A new choice is a new specimen: a `default…` prop is read only as it mounts. */}
            <div key={JSON.stringify([row, size, set])} className="flex flex-row justify-center">
              {specimen}
            </div>
          </div>
          <div className="relative flex flex-row items-start px-4 py-4 gap-4">
            <Hairline edge="top" />
            <div className="flex-1 min-w-0">
              <Code source={code} />
            </div>
            <div className="flex flex-col shrink-0">
              <CopyButton
                text={code}
                label={`Copy ${props.name} code`}
                clipboard={props.clipboard}
              />
            </div>
          </div>
        </div>
        {controls ? (
          <div
            className={`relative flex flex-col gap-4 px-4 py-4 ${split ? "w-[50ch] shrink-0" : ""}`}
          >
            <Hairline edge={split ? "left" : "top"} />
            {axes.rows.length < 2 ? null : (
              <div className="flex flex-col">
                <span className={label}>{axes.rowName}</span>
                <Segments
                  label={axes.rowName}
                  choices={axes.rows}
                  value={row}
                  onChange={setRow}
                  wrap
                />
              </div>
            )}
            {axes.sizes.length < 2 ? null : (
              <div className="flex flex-col">
                <span className={label}>{axes.sizeName ?? "Size"}</span>
                <Segments
                  label={axes.sizeName ?? "Size"}
                  choices={axes.sizes}
                  value={size}
                  onChange={setSize}
                  wrap
                />
              </div>
            )}
            {flags.length === 0 && axes.opens !== true ? null : (
              <div className="flex flex-col">
                <span className={label}>State</span>
                <div className="flex flex-row flex-wrap gap-x-4 gap-y-4">
                  {axes.opens === true ? (
                    <Switch
                      isSelected={open}
                      onChange={setOpen}
                      className={pixels ? "text-sm" : ""}
                    >
                      Open
                    </Switch>
                  ) : null}
                  {flags.map((flag) => (
                    <Switch
                      key={flag.id}
                      isSelected={on[flag.id] === true}
                      onChange={(next) => setOn((current) => ({ ...current, [flag.id]: next }))}
                      className={pixels ? "text-sm" : ""}
                    >
                      {flag.label}
                    </Switch>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
