import {
  createElement,
  Fragment,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import { startTimer } from "./runtime/timers.ts";

const NOTICE_MS = 6000;

export interface InputNotice {
  /** Shows `message` over the bottom row; without a mounted `wrap` it does nothing. */
  readonly notify: (message: string) => void;
  /** The app's tree with the notice beside it, which draws nothing until there is a message. */
  readonly wrap: (element: ReactNode) => ReactElement;
}

export function createInputNotice(): InputNotice {
  let show: ((shown: { readonly message: string }) => void) | undefined;
  function Notice(): ReactElement | null {
    // A new object each time, so a repeated message restarts its timer.
    const [shown, setShown] = useState<{ readonly message: string } | null>(null);
    useEffect(() => {
      show = setShown;
      return () => {
        show = undefined;
      };
    }, []);
    useEffect(() => {
      if (shown === null) return undefined;
      const timer = startTimer(() => setShown(null), NOTICE_MS);
      return () => {
        timer.cancel();
      };
    }, [shown]);
    if (shown === null) return null;
    return createElement(
      "div",
      {
        role: "alert",
        pointerEvents: "none",
        className: "absolute bottom-0 left-0 right-0 bg-warning text-warning-foreground",
      },
      shown.message,
    );
  }
  return {
    notify: (message) => show?.({ message }),
    wrap: (element) => createElement(Fragment, null, element, createElement(Notice)),
  };
}
