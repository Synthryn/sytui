# Limitations and behaviour notes

Behaviour that components and the engine guarantee (or do not) and that no
component page states yet. The limitations page absorbs this file.

## Scrolling

- The engine owns scrolling. Rust picks the container and the rows of a wheel
  report or navigation key, runs glides on its motion clock (which also wakes
  the frame loop), and glides a focus reveal (Tab to a control below the fold)
  instead of jumping. The TypeScript host only forwards gestures.
- A lone mouse-wheel notch moves three rows; a dense stream of wheel reports (a
  trackpad) moves one row each. PageUp, PageDown, Home and End glide to their
  row in about a tenth of a second, and any other scroll ends the glide where
  it stands.
- `onWheel` on an element claims a wheel report; `event.scroll(handle)` forwards
  it to a scroller.
- `onScroll` on `view` and `scroll-area` fires from each accepted commit in which
  the element's scroll offset changed (a wheel, key or glide step, `scrollTo`, or
  a focus reveal), with the offset, extent and content box of that commit. The
  event arrives after the frame is written, so a position readout set from it
  trails by a frame. Do not drive a scrollbar thumb from it.
- A `view` with `scrollThumb` inside a track view whose previous sibling is the
  scroll container is sized and placed by the engine in the same commit that
  scrolls the container, so the thumb never follows the content by a frame.
- An anchored or owner-relative overlay in a scrolled container follows the
  engine's scroll (the overlay plan is made again from the commit that moved it).

## Chart labels

`Chart` with `profile="paint"` or `"auto"` prints text around its plot: a value
at every y tick, the authored point labels under the plot (one that would touch
its neighbour is left out) and, with `showLegend`, a row of coloured swatches and
series labels above it. The engine has no text that only the graphics route
paints, so the labels are cell text over the plot's margins on both routes and
the cell plot leaves its own legend out. They need a generated cell plot under
them: a chart whose fallback is the table (`mode` unset or `"table"`) or an
authored `cellFallback` stays unlabelled.

## Private incubation

Every package is a private `0.0.0` incubation alpha: no public registry
publication and no release-qualified terminal matrix.
