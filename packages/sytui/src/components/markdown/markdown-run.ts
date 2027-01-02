import { Component, type ReactNode } from "react";
import { shareOfLimits } from "../../react/direct/element-room.ts";
import type { KeepsRoom } from "../../react/direct/fiber.ts";
import { ElementLimitError, isOfFrame } from "../../react/direct/load.ts";
import type { MarkdownFit } from "./markdown-fit.ts";

/** What the first run of a text leaves free: the frames and notes of many texts need it. */
const FIRST_SHARES = 8;

interface MarkdownRunProps {
  readonly fit: MarkdownFit;
  readonly isFirst: boolean;
  /** Offsets of the run in the text drawn. */
  readonly start: number;
  readonly end: number;
  readonly children?: ReactNode;
}

interface Failure {
  readonly failure: { readonly error: unknown } | null;
}

/** A run of blocks. One the app has no room for is taken back, and the document is cut there. */
export class MarkdownRun extends Component<MarkdownRunProps, Failure> {
  override state: Failure = { failure: null };

  static getDerivedStateFromError(error: unknown): Failure {
    return { failure: { error } };
  }

  static sharesKept(props: unknown): number {
    return Reflect.get(Object(props), "isFirst") === true ? FIRST_SHARES : 1;
  }

  override componentDidCatch(error: unknown): void {
    const { fit, start, end } = this.props;
    fit.refuse(start, end, error instanceof ElementLimitError ? error.refusal : null);
    this.setState({ failure: null });
  }

  override render(): ReactNode {
    const { fit, children } = this.props;
    const { failure } = this.state;
    if (failure !== null) {
      // Any other error belongs to the boundary around the document.
      if (!(failure.error instanceof ElementLimitError)) throw failure.error;
      fit.full = true;
    }
    return fit.full ? null : children;
  }
}
MarkdownRun satisfies KeepsRoom;

interface MarkdownFrameProps {
  readonly children?: ReactNode;
}

/** The element of a whole document with its note: nothing while the app has no room even for these. */
export class MarkdownFrame extends Component<MarkdownFrameProps, Failure> {
  override state: Failure = { failure: null };
  #stop: (() => void) | null = null;
  #hasTried = false;

  static getDerivedStateFromError(error: unknown): Failure {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown): void {
    if (!(error instanceof ElementLimitError) || error.refusal === null) return;
    const { room, measure, shares } = error.refusal;
    this.#stop = room.whenFree({
      measure,
      shares,
      room: shareOfLimits(1 / 64),
      tried: this.#hasTried ? room.lasting(measure) : null,
      isAfterFrame: isOfFrame(measure),
      retry: () => {
        this.#hasTried = true;
        this.setState({ failure: null });
      },
    });
  }

  override componentWillUnmount(): void {
    this.#stop?.();
  }

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === null) return this.props.children;
    if (!(failure.error instanceof ElementLimitError)) throw failure.error;
    return null;
  }
}
