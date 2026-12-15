import { startTimer, type Timer } from "../../runtime/timers.ts";
import { useEffect, useRef } from "react";
import type { PressEvent } from "./events.ts";
import { useEvent } from "./utils.ts";

/** Delay before a held press starts repeating, and the gap between repeats. */
export const REPEAT_DELAY_MS = 400;
export const REPEAT_INTERVAL_MS = 60;

export interface UseStepperRepeatProps {
  /** Takes one step. */
  step: () => void;
  /** A held press ends when this turns true: a disabled button gets no press-end. */
  isDisabled: boolean;
}

export interface StepperRepeat {
  /** Steps once; a mouse press that is held keeps stepping. Give it to the button's `onPressStart`. */
  onPressStart: (event: PressEvent) => void;
  /** Ends the repeat. Give it to the button's `onPressEnd`. */
  onPressEnd: () => void;
}

/**
 * Hold-to-repeat for a stepper button (a number field's increment, a spin control): a press
 * steps at once, and a held mouse press repeats after a delay. A key press is instant and
 * never repeats; the keyboard's own key repeat does that.
 */
export function useStepperRepeat(props: UseStepperRepeatProps): StepperRepeat {
  const timer = useRef<Timer | null>(null);
  const stop = useEvent((): void => {
    timer.current?.cancel();
    timer.current = null;
  });
  const step = useEvent(props.step);
  const repeat = useEvent((delay: number): void => {
    function tick(wait: number): void {
      timer.current = startTimer(() => {
        step();
        tick(REPEAT_INTERVAL_MS);
      }, wait);
    }
    tick(delay);
  });
  useEffect(() => {
    if (props.isDisabled) stop();
  }, [props.isDisabled, stop]);
  useEffect(() => stop, [stop]);
  return {
    onPressStart: (event) => {
      step();
      if (event.pointerType !== "keyboard") repeat(REPEAT_DELAY_MS);
    },
    onPressEnd: stop,
  };
}
