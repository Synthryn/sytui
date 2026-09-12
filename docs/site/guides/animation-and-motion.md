# Animation and motion

Terminal motion is authored at the component boundary. The host owns when a
new frame is rendered; components do not start timers or assume a browser
animation loop.

## Animate an indeterminate Progress

`Progress` accepts a host-provided `frame` for its indeterminate marker. Set
`animated` when the host wants the marker to move. The component renders one
bounded cell surface for each call:

```ts
import type { UIElement } from "sytui";
import { Progress } from "sytui/ui";

export function progressAtFrame(frame: number, reducedMotion: boolean): UIElement {
  return Progress({
    columns: 20,
    frame,
    indeterminate: true,
    animated: !reducedMotion,
    reducedMotion,
    noMotion: reducedMotion,
    label: "syncing",
  });
}
```

Advance `frame` from the application or host scheduler and re-render the
returned element at that host's cadence. `Progress` does not schedule work;
`animated` only changes whether the supplied frame selects a moving marker.
Use safe integer frame values so the host can make the sequence repeatable in a
test.

The motion policy is explicit:

| Inputs                                                      | Result                                                                             |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `animated: true`, `reducedMotion: false`, `noMotion: false` | The indeterminate marker follows `frame`; live semantics remain polite by default. |
| `reducedMotion: true` or `noMotion: true`                   | A stable `?` marker is rendered and live announcements are off.                    |
| `animated: false`                                           | The marker is stable even when a frame is supplied.                                |

Determinate progress does not need a frame. Pass `value` and `max`; its cell
track and progressbar value remain stable until the application state changes.

## Customize a Drawer for local and remote sessions

`Drawer` is the left-edge form of the `Sheet` surface. Its `motion` prop is a
presentation hint, not a terminal animation timeline. Use `remoteSession` when
the host knows the surface is travelling over a remote route, and make the
reduced-motion decision in application state:

```ts
import type { UIElement } from "sytui";
import { Drawer, Text } from "sytui/ui";

interface DrawerOptions {
  readonly columns: number;
  readonly open: boolean;
  readonly reducedMotion: boolean;
  readonly remoteSession: boolean;
}

export function navigationDrawer(options: DrawerOptions): UIElement {
  const staticPresentation = options.reducedMotion || options.remoteSession;
  return Drawer({
    columns: options.columns,
    open: options.open,
    label: "navigation",
    motion: staticPresentation ? "none" : "decorative",
    reducedMotion: options.reducedMotion,
    remoteSession: options.remoteSession,
    children: Text({ text: "navigation links" }),
  });
}
```

`motion: "decorative"` leaves the local presentation non-static, while
`motion: "none"`, `reducedMotion`, or `remoteSession` produces a static
presentation. This prop does not schedule a transition; the surface retains
Dialog lifecycle, focus, and dismissal behavior in all cases. None of these
props changes the terminal route.

## Component motion is not CSS animation

Tailwind/CSS `transition-*`, `duration-*`, `delay-*`, `animate-*`, and
`@keyframes` declarations do not currently have a typed StyleIR or terminal
scheduler route. Do not claim that a CSS class animates a SyTUI surface. The
compatibility layer can identify these motion declarations, but the current
runtime fails closed instead of pretending to run browser CSS. Use component
props such as `Progress`'s `frame`/`animated` or `Drawer`'s motion policy, then
let the host own state updates. See the [Tailwind compatibility reference](../reference/tailwind-compatibility.md)
for the current support classification.

For a deterministic check without sleeps, render successive `Progress` frames
directly and assert the static semantics of a remote `Drawer` in the [testing
recipe](testing.md).
