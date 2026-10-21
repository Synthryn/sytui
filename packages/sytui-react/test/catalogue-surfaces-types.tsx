import * as UI from "@sytui/react";

export const validSurfaces = (
  <>
    <UI.Avatar initials="AB" badge={<text>Online</text>} icon={<text>A</text>} />
    <UI.Image alt="Diagram" bounds={{ columns: 8, rows: 4 }} />
    <UI.Media alt="Diagram" bounds={{ columns: 8, rows: 4 }} />
    <UI.Chart points={[]} />
    <UI.Sparkline values={[0, null, Number.NaN]} />
    <UI.TerminalSurface state="loading" />
    <UI.Inspector items={[]} />
    <UI.LogViewer lines={["ready"]} filter={() => true} />
    <UI.Transcript
      records={[{ id: "a", text: "ready" }]}
      renderRecord={(record) => record.text ?? ""}
    />
    <UI.ProcessView />
    <UI.AgentStream entries={[]} />
    <UI.StructuredToolParts parts={[]} />
    <UI.ApprovalQueue requests={[]} />
    <UI.QuestionQueue pending={[]} />
    <UI.PromptCompletion items={[]} />
    <UI.PromptHistory entries={[]} />
    <UI.PromptTools completion={{ items: [] }} history={{ entries: [] }} />
    <UI.CompactActions items={[]} />
    <UI.ThemePicker
      themes={[]}
      onAction={(context) => {
        const command: string = context.commandId;
        void command;
      }}
    />
  </>
);

const extra = { missing: true };
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const avatarExtra = <UI.Avatar {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const imageExtra = <UI.Image alt="x" bounds={{ columns: 1, rows: 1 }} {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const mediaExtra = <UI.Media alt="x" bounds={{ columns: 1, rows: 1 }} {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const chartExtra = <UI.Chart {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const sparklineExtra = <UI.Sparkline {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const terminalExtra = <UI.TerminalSurface {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const inspectorExtra = <UI.Inspector {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const logExtra = <UI.LogViewer {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const transcriptExtra = <UI.Transcript {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const processExtra = <UI.ProcessView {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const agentExtra = <UI.AgentStream {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const partsExtra = <UI.StructuredToolParts {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const approvalExtra = <UI.ApprovalQueue {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const questionExtra = <UI.QuestionQueue {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const completionExtra = <UI.PromptCompletion {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const historyExtra = <UI.PromptHistory {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const toolsExtra = <UI.PromptTools {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const compactExtra = <UI.CompactActions items={[]} {...extra} />;
// @ts-expect-error Unknown props and extra-only spreads remain rejected.
export const themeExtra = <UI.ThemePicker themes={[]} {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const literalExtra = <UI.Chart missing={true} />;
// @ts-expect-error Native required media intent remains required.
export const missingImageIntent = <UI.Image />;
// @ts-expect-error Native required action descriptors remain required.
export const missingCompactItems = <UI.CompactActions />;
// @ts-expect-error Native required theme options remain required.
export const missingThemes = <UI.ThemePicker />;
// @ts-expect-error Semantic callbacks are not browser callbacks.
export const invalidCallback = <UI.LogViewer onAction={(_event: string) => undefined} />;
