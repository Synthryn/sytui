import { Component, createElement, type ReactNode } from "react";
import { logEvent } from "../../core/logging.ts";
import { errorText } from "../../handler-errors.ts";
import { useLocale } from "../shared/i18n.ts";
import { defineStrings } from "../shared/strings.ts";

const boundaryString = defineStrings("errorBoundary", {
  en: { failed: "This part of the app failed", retry: "Try again" },
  de: { failed: "Dieser Teil der App ist fehlgeschlagen", retry: "Erneut versuchen" },
  ja: { failed: "アプリのこの部分でエラーが発生しました", retry: "再試行" },
  he: { failed: "חלק זה של היישום נכשל", retry: "נסה שוב" },
});

export interface ErrorBoundaryProps {
  readonly children?: ReactNode;
  /** What to draw in place of the failed subtree. Default: the message and a retry on press. */
  readonly fallback?: ReactNode | ((error: unknown, retry: () => void) => ReactNode);
  /** Called once per failure, for a log or a report. */
  readonly onError?: (error: unknown, componentStack: string) => void;
  /** Try the children again when one of these changes (`Object.is`), say the id of what is shown. */
  readonly resetKeys?: readonly unknown[];
}

interface ErrorBoundaryState {
  readonly failure: { readonly error: unknown } | null;
}

function DefaultFallback(props: {
  readonly error: unknown;
  readonly retry: () => void;
}): ReactNode {
  const { locale } = useLocale();
  const message = errorText(props.error);
  return createElement(
    "div",
    {
      role: "alert",
      className: "flex flex-col gap-0 border border-destructive bg-background text-foreground px-1",
    },
    createElement("span", { className: "font-bold" }, boundaryString(locale, "failed")),
    createElement("span", null, message),
    createElement(
      "button",
      { className: "w-fit underline", onClick: props.retry },
      boundaryString(locale, "retry"),
    ),
  );
}

/** Contains a failure to its subtree: a render, effect or element error draws `fallback` there and the rest of the app stays. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { failure: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { failure: { error } };
  }

  override componentDidCatch(
    error: unknown,
    info: { readonly componentStack?: string | null },
  ): void {
    logEvent("error", "sytui.boundary.caught", {
      message: errorText(error),
    });
    this.props.onError?.(error, info.componentStack ?? "");
  }

  override componentDidUpdate(
    previous: ErrorBoundaryProps,
    previousState: ErrorBoundaryState,
  ): void {
    const { resetKeys = [] } = this.props;
    const before = previous.resetKeys ?? [];
    const changed =
      resetKeys.length !== before.length ||
      resetKeys.some((key, index) => !Object.is(key, before[index]));
    // A failure that came with this very change is the new key's own: retrying would report it twice.
    if (changed && previousState.failure !== null && this.state.failure !== null) this.#retry();
  }

  readonly #retry = (): void => this.setState({ failure: null });

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === null) return this.props.children;
    const { fallback } = this.props;
    if (typeof fallback === "function") return fallback(failure.error, this.#retry);
    if (fallback !== undefined) return fallback;
    return createElement(DefaultFallback, { error: failure.error, retry: this.#retry });
  }
}
