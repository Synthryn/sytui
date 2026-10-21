import {
  AppShell,
  CenteredStage,
  Grid,
  Navbar,
  ResponsiveShell,
  type GridItem,
} from "@sytui/react";

const items: readonly GridItem[] = [{ id: "one", columnSpan: 2, content: <text>One</text> }];
export const layoutTypes = (
  <AppShell
    columns="auto"
    rows="auto"
    navbar={
      <Navbar>
        <text>Commands</text>
      </Navbar>
    }
    sidebar={<text>Navigation</text>}
    legend={<text>Help</text>}
    commandBar={<text>Actions</text>}
    softCommandBar={<text>Soft actions</text>}
    statusBar={<text>Status</text>}
  >
    <CenteredStage maxWidth={60}>
      <Grid items={items} columns={[{ kind: "fraction", weight: 1 }, 10]}>
        <text key={1n}>Keyed</text>
      </Grid>
    </CenteredStage>
    <ResponsiveShell columns={39} narrowMode="stack" sidebar={<text>Sidebar</text>} />
  </AppShell>
);

// @ts-expect-error Native width remains numeric or auto, not CSS.
export const badWidth = <AppShell columns="100%" />;
// @ts-expect-error Unknown region names remain rejected.
export const badSlot = <AppShell footer={<text>Footer</text>} />;
export const badRegion = (
  // @ts-expect-error Named slots require React children, not native semantic elements.
  <AppShell sidebar={{ kind: "view", key: null, props: {}, children: [] }} />
);
// @ts-expect-error ResponsiveShell requires a host-supplied numeric width.
export const missingWidth = <ResponsiveShell />;
// @ts-expect-error Grid placement remains native numeric placement.
export const badPlacement = <Grid items={[{ row: "first" }]} />;
// @ts-expect-error Grid track descriptors retain native exact types.
export const badTrack = <Grid columns={[{ kind: "pixels", value: 10 }]} />;
// @ts-expect-error Unknown item descriptor keys are rejected.
export const badItem: GridItem = { missing: true, content: <text /> };
const extra = { maxWidth: 60, missing: true };
// @ts-expect-error Variable spread extras remain rejected.
export const badSpread = <CenteredStage {...extra} />;
// @ts-expect-error Region props do not widen semantic callbacks.
export const badCallback = <AppShell onAction={(_context: number) => undefined} />;
