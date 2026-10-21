import {
  Breadcrumb,
  EmptyState,
  FailureState,
  LoadingState,
  Spinner,
  StatusState,
  Text,
  ThemePreview,
} from "@sytui/react";
import { DEFAULT_THEME } from "../../sytui-core/src/index.ts";

export const displayTypes = (
  <>
    <Breadcrumb items={[{ id: "home", label: "Home" }]} currentId="home" separator="/" />
    <EmptyState message="No results" partStyles={{ message: { className: "fg-muted" } }} />
    <FailureState description="Try again" />
    <LoadingState label="Fetching" />
    <Spinner active frame={2} frames="abcd" />
    <StatusState kind="failure" message="Offline" />
    <Text tone="accent" selectable={false}>
      Ready
    </Text>
    <ThemePreview theme={DEFAULT_THEME} maxTokens={2} maxGlyphs={1} />
  </>
);

const validText = { text: "Ready", selectable: false, tone: "muted" as const };
export const validTextSpread = <Text {...validText} />;
export const semanticCallback = (
  <Breadcrumb
    items={[]}
    onAction={(context) => {
      const commandId: string = context.commandId;
      void commandId;
    }}
  />
);
// @ts-expect-error Callbacks receive semantic contexts, not browser events.
export const invalidCallback = <Breadcrumb items={[]} onAction={(_context: string) => undefined} />;

const extra = { missing: 1 };
// @ts-expect-error Unknown literal props remain rejected.
export const breadcrumbLiteral = <Breadcrumb items={[]} missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const breadcrumbSpread = <Breadcrumb items={[]} {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const emptyLiteral = <EmptyState missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const emptySpread = <EmptyState {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const failureLiteral = <FailureState missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const failureSpread = <FailureState {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const loadingLiteral = <LoadingState missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const loadingSpread = <LoadingState {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const spinnerLiteral = <Spinner missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const spinnerSpread = <Spinner {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const statusLiteral = <StatusState kind="empty" missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const statusSpread = <StatusState kind="empty" {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const textLiteral = <Text missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const textSpread = <Text {...extra} />;
// @ts-expect-error Unknown literal props remain rejected.
export const themeLiteral = <ThemePreview theme={DEFAULT_THEME} missing={1} />;
// @ts-expect-error Unknown variable spread props remain rejected.
export const themeSpread = <ThemePreview theme={DEFAULT_THEME} {...extra} />;
// @ts-expect-error Breadcrumb requires its native items.
export const missingItems = <Breadcrumb />;
// @ts-expect-error StatusState requires its native lifecycle discriminator.
export const missingKind = <StatusState />;
// @ts-expect-error Lifecycle values stay exact.
export const invalidKind = <StatusState kind="ready" />;
// @ts-expect-error Convenience states do not expose the discriminator.
export const invalidEmptyKind = <EmptyState kind="failure" />;
// @ts-expect-error ThemePreview requires the native theme.
export const missingTheme = <ThemePreview />;
// @ts-expect-error Text tones stay exact.
export const invalidTone = <Text tone="warning" />;
// @ts-expect-error Frames remain numeric, not animation callbacks.
export const invalidFrame = <Spinner frame={() => 1} />;
