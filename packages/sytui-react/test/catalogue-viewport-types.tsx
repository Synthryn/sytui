import * as UI from "@sytui/react";

export const validViewportDisplay = (
  <>
    <UI.Alert title="Offline" dismissible closeCommandId="dismiss" />
    <UI.AsciiHeading text="SyTUI" />
    <UI.Badge count={10n} icon={<UI.Text text="!" />} />
    <UI.CodeBlock code="const value = 1" highlighter={(line) => [{ kind: "plain", text: line }]} />
    <UI.Diff before="old" after="new" />
    <UI.Divider orientation="vertical" />
    <UI.Gauge value={[10, 20]} />
    <UI.KeyHint available={false} />
    <UI.KeyboardLegend items={[]} />
    <UI.Markdown source="# Heading" highlighter={(line) => [{ kind: "plain", text: line }]} />
    <UI.Meter value={30} />
    <UI.Progress value={30} />
    <UI.QRCode content="sytui" />
    <UI.RichText runs={[{ text: "hello" }]} />
    <UI.RichText spans={[{ text: "hello" }]} />
    <UI.RichText blocks={[{ kind: "paragraph", text: "hello" }]} />
    <UI.RichTextBlocks blocks={[{ kind: "paragraph", text: "hello" }]} />
    <UI.StatusBar items={[]} left={<UI.Text text="Ready" />} />
  </>
);

const extra = { unexpected: true };
// @ts-expect-error Unknown literal props are rejected.
export const alertLiteral = <UI.Alert unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const alertSpread = <UI.Alert {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const headingLiteral = <UI.AsciiHeading unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const headingSpread = <UI.AsciiHeading {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const badgeLiteral = <UI.Badge unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const badgeSpread = <UI.Badge {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const codeLiteral = <UI.CodeBlock code="" unexpected />;
// @ts-expect-error Variable spreads cannot add unknown props.
export const codeSpread = <UI.CodeBlock code="" {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const diffLiteral = <UI.Diff unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const diffSpread = <UI.Diff {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const dividerLiteral = <UI.Divider unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const dividerSpread = <UI.Divider {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const gaugeLiteral = <UI.Gauge unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const gaugeSpread = <UI.Gauge {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const hintLiteral = <UI.KeyHint unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const hintSpread = <UI.KeyHint {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const legendLiteral = <UI.KeyboardLegend unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const legendSpread = <UI.KeyboardLegend {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const markdownLiteral = <UI.Markdown unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const markdownSpread = <UI.Markdown {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const meterLiteral = <UI.Meter value={1} unexpected />;
// @ts-expect-error Variable spreads cannot add unknown props.
export const meterSpread = <UI.Meter value={1} {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const progressLiteral = <UI.Progress unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const progressSpread = <UI.Progress {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const qrLiteral = <UI.QRCode unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const qrSpread = <UI.QRCode {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const richLiteral = <UI.RichText spans={[]} unexpected />;
// @ts-expect-error Variable spreads cannot add unknown props.
export const richSpread = <UI.RichText spans={[]} {...extra} />;
// @ts-expect-error The native content union requires runs, spans, or blocks.
export const richMissingContent = <UI.RichText />;
// @ts-expect-error Unknown literal props are rejected.
export const blocksLiteral = <UI.RichTextBlocks blocks={[]} unexpected />;
// @ts-expect-error Variable spreads cannot add unknown props.
export const blocksSpread = <UI.RichTextBlocks blocks={[]} {...extra} />;
// @ts-expect-error Unknown literal props are rejected.
export const statusLiteral = <UI.StatusBar unexpected />;
// @ts-expect-error Extra-only variable spreads are rejected.
export const statusSpread = <UI.StatusBar {...extra} />;
// @ts-expect-error Semantic callbacks are not browser events.
export const invalidAction = <UI.Alert onAction={(_value: string) => undefined} />;
// @ts-expect-error Native code is required.
export const missingCode = <UI.CodeBlock />;
// @ts-expect-error Native scalar value is required.
export const missingMeter = <UI.Meter />;
// @ts-expect-error Native blocks are required.
export const missingBlocks = <UI.RichTextBlocks />;
