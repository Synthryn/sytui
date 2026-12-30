import type { ComponentDoc } from "../shared/doc.ts";
import { axesOf, every } from "../shared/axes.ts";
import { Notice, NoticeDescription, NoticeTitle, type NoticeProps } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex w-full flex-col gap-1">
    <Notice tone="info">
      <NoticeTitle>Update available</NoticeTitle>
      <NoticeDescription>Restart to install it.</NoticeDescription>
    </Notice>
    <Notice tone="destructive">
      <NoticeTitle>Sign in failed</NoticeTitle>
    </Notice>
  </div>
);
// #endregion

type Tone = NonNullable<NoticeProps["tone"]>;

const tones = every<Tone>()({
  neutral: "Neutral",
  info: "Info",
  success: "Success",
  warning: "Warning",
  destructive: "Destructive",
});

const toneOf = (row: string): Tone =>
  row === "info" || row === "success" || row === "warning" || row === "destructive"
    ? row
    : "neutral";

const doc: ComponentDoc = {
  name: "Notice",
  slug: "notice",
  group: "Status",
  stage: "wide",
  description: "A message that stays in the page, with a tone, a title and a description.",
  Demo,
  axes: axesOf({
    rowName: "Tone",
    rows: tones,
    cell: 24,
    draw: (row) => (
      <Notice tone={toneOf(row)}>
        <NoticeTitle>Backup</NoticeTitle>
      </Notice>
    ),
    code: (row) => `<Notice tone="${row}"><NoticeTitle>Backup</NoticeTitle></Notice>`,
  }),
  props: [
    {
      name: "tone",
      type: '"neutral" | "info" | "success" | "warning" | "destructive"',
      default: '"neutral"',
      description: "Colour and icon; `warning` and `destructive` are alerts.",
    },
    {
      name: "icon",
      type: "IconName | null",
      description: "Replaces the tone's icon; `null` draws none.",
    },
    {
      name: "className",
      type: "string | function",
      description: "A string adds classes; a function replaces them.",
    },
    {
      name: "children",
      type: "ReactNode",
      description: "`NoticeTitle`, `NoticeDescription` or other content.",
    },
  ],
  renderProps: [],
  dataAttributes: [{ name: "data-tone", description: "The tone." }],
  keys: [],
  a11y: {
    role: "status, or alert for warning and destructive",
    name: "none",
    states: [],
    notes: ["Say what happened in words; the colour and icon only repeat it."],
  },
  source: `const Demo = () => (
  <div className="flex w-full flex-col gap-1">
    <Notice tone="info">
      <NoticeTitle>Update available</NoticeTitle>
      <NoticeDescription>Restart to install it.</NoticeDescription>
    </Notice>
    <Notice tone="destructive">
      <NoticeTitle>Sign in failed</NoticeTitle>
    </Notice>
  </div>
);`,
};

export default doc;
