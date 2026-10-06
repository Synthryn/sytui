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

## Typed motion utilities stay host-owned

Tailwind/CSS `transition-*`, `duration-*`, `delay-*`, `ease-*`, and bounded
`animate-*` classes are admitted only through the Rust-backed motion authoring
adapter. The public `sytui` facade installs that adapter when the application
starts, so ordinary application code keeps using `sytui` and `sytui/ui`:

These TSX examples require project-level `jsxImportSource: "sytui"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { createApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

const source = staticSource(
  Text({
    className: "transition-opacity duration-200 ease-out",
    text: "syncing",
  }),
);
const app = createApp({
  source,
});
```

Do not import `@sytui/host-node`, `@sytui/jsx`, or `@sytui/ui` for ordinary
application code. Those lower-level package roots are reserved for controlled
host integrations; their adapter and reconciler wiring is outside this recipe.

The adapter returns a clock-free typed artifact; it does not add a browser
animation loop or JavaScript interpolation. For example,
`transition-opacity duration-200 ease-out` is retained as one
bounded transition with typed opacity, duration, and easing fields. Reduced
motion is forwarded to Rust and collapses duration and delay deterministically.
The host still owns state changes and frame cadence, so `Progress`'s
`frame`/`animated` and `Drawer`'s motion policy remain useful for components
that need explicit application state. Arbitrary filters and transforms, and
browser-only keyframe compatibility, remain unsupported and fail with stable
diagnostics. See the [Tailwind compatibility reference](../reference/tailwind-compatibility.md)
for the current support classification.

For a deterministic check without sleeps, render successive `Progress` frames
directly and assert the static semantics of a remote `Drawer` in the [testing
recipe](testing.md).
