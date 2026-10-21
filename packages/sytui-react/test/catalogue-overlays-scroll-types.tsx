import {
  Dialog,
  ConfirmDialog,
  Drawer,
  Sheet,
  Overlay,
  Popover,
  Tooltip,
  Toast,
  ToastStack,
  ScrollArea,
  ScrollBar,
  ScrollBarCorner,
  SplitPane,
  ResizableRegion,
} from "@sytui/react";

export const validOverlaysScroll = (
  <>
    <Dialog
      title={<text>Title</text>}
      descriptionContent={<text>Details</text>}
      close={<text>Close</text>}
      open
      invokerId={1n}
      onAction={(context) => {
        void context.commandId;
      }}
    />
    <ConfirmDialog severity="destructive" confirmId={2n} cancelId={3n} />
    <Drawer side="left" title={<text>Drawer</text>} />
    <Sheet side="bottom" close={<text>Close</text>} />
    <Overlay layer="popover">
      <text>Overlay</text>
    </Overlay>
    <Popover anchorId={1n} dismissible />
    <Tooltip id={4n} content="Help">
      <text>Trigger</text>
    </Tooltip>
    <Toast message="Saved" tone="success" />
    <ToastStack items={[]} />
    <ScrollArea offsetRow={2}>
      <text key="row">Row</text>
    </ScrollArea>
    <ScrollBar contentSize={100} viewportSize={10} offset={20} />
    <ScrollBarCorner />
    <SplitPane panes={[<text>A</text>, [<text key="b">B</text>]]} />
    <ResizableRegion content={<text>Content</text>} size={10} />
  </>
);
const extra = { unexpected: true };
// @ts-expect-error Unknown props are rejected even through extra-only variable spreads.
export const badDialog = <Dialog {...extra} />;
// @ts-expect-error Unknown props are rejected.
export const badConfirm = <ConfirmDialog browserModal />;
// @ts-expect-error Drawer retains native side literals.
export const badDrawer = <Drawer side="center" />;
// @ts-expect-error Sheet retains native dimensions.
export const badSheet = <Sheet size="10px" />;
// @ts-expect-error Overlay retains native layers.
export const badOverlay = <Overlay layer="tooltip" />;
// @ts-expect-error Browser callbacks are not facade actions.
export const badPopover = <Popover onClick={() => undefined} />;
// @ts-expect-error Tooltip requires a native identity.
export const badTooltip = <Tooltip content="Help" />;
// @ts-expect-error Toast tone is native typed.
export const badToast = <Toast tone="neutral" />;
// @ts-expect-error Queue items are native typed.
export const badToastStack = <ToastStack items={[{ unknown: true }]} />;
// @ts-expect-error Scroll offsets remain numeric.
export const badScrollArea = <ScrollArea offsetRow="2" />;
// @ts-expect-error Scrollbar orientation remains native typed.
export const badScrollBar = <ScrollBar orientation="diagonal" />;
// @ts-expect-error Unknown variable props cannot enter native corner props.
export const badCorner = <ScrollBarCorner {...extra} />;
// @ts-expect-error Exactly two panes are required.
export const badSplit = <SplitPane panes={[<text />]} />;
// @ts-expect-error Resize callbacks use semantic action context.
export const badResize = <ResizableRegion onAction={(_event: MouseEvent) => undefined} />;
export const badContent = (
  // @ts-expect-error Native semantic trees are not React region content.
  <ResizableRegion content={{ kind: "view", key: null, props: {}, children: [] }} />
);
// @ts-expect-error Known props do not make variable spread extras admissible.
export const badKnownSpread = <Dialog {...{ open: true, unexpected: true }} />;
