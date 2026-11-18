// Frozen audit inventory, in original results[] order (the 187 audit rows, then the T-58 families).
// The source has no explicit IDs.
const families: readonly (readonly [string, string])[] = [
  ["Spacing", "p-4 px-4 py-2 m-2 -mt-1 space-x-2 gap-2 gap-x-3 p-[3px] p-px ps-2"],
  ["Sizing", "w-full w-64 w-1/2 h-screen min-w-0 max-w-md size-8 w-[37ch] w-dvw aspect-video"],
  [
    "Flexbox",
    "flex flex-row flex-col flex-1 grow shrink-0 basis-1/3 items-center justify-between flex-wrap self-end order-2",
  ],
  [
    "Grid",
    "grid grid-cols-3 col-span-2 grid-rows-[auto_1fr] place-items-center grid-flow-col auto-rows-fr",
  ],
  ["Positioning", "relative absolute inset-0 top-2 z-10 fixed sticky translate-x-2 isolate"],
  [
    "Display/overflow",
    "hidden block inline-flex overflow-hidden overflow-y-auto truncate line-clamp-2 visible invisible",
  ],
  [
    "Typography",
    "text-sm text-xl font-bold font-mono italic underline line-through uppercase tracking-wide leading-tight text-center text-right whitespace-nowrap break-words text-ellipsis font-[600]",
  ],
  [
    "Colors",
    "text-white bg-blue-600 bg-red-500/50 text-slate-400 border-zinc-700 bg-[#ff0000] bg-(--accent) bg-transparent text-current fill-current accent-pink-500 caret-blue-500",
  ],
  [
    "Borders/radius",
    "border border-2 border-t rounded rounded-xl rounded-full rounded-t-lg border-dashed outline-2 outline-offset-2 ring-2 ring-blue-500 divide-y",
  ],
  [
    "Effects",
    "shadow shadow-lg shadow-blue-500/50 inset-shadow-sm opacity-50 mix-blend-multiply drop-shadow-md text-shadow-sm",
  ],
  [
    "Gradients",
    "bg-linear-to-r from-blue-500 via-purple-500 to-pink-500 bg-radial bg-conic bg-linear-45",
  ],
  ["Filters", "blur-sm brightness-50 grayscale backdrop-blur-md saturate-150 invert"],
  [
    "Transforms",
    "scale-105 hover:scale-105 rotate-45 translate-y-1 skew-x-3 origin-center transform-gpu perspective-normal rotate-x-12",
  ],
  [
    "Transitions",
    "transition transition-all transition-colors transition-opacity duration-200 delay-100 ease-in-out ease-[cubic-bezier(0.4,0,0.2,1)] transition-discrete starting:opacity-0",
  ],
  [
    "Animations",
    "animate-spin animate-pulse animate-bounce animate-ping animate-[wiggle_1s_ease-in-out_infinite]",
  ],
  [
    "State variants",
    "hover:bg-blue-500 focus:ring-2 focus-visible:outline active:scale-95 disabled:opacity-50 aria-selected:bg-blue-500 data-[state=open]:block group-hover:text-white peer-checked:bg-green-500 has-[:checked]:bg-blue-50 not-hover:opacity-75 in-focus:opacity-100 open:block invalid:border-red-500 first:mt-0 odd:bg-gray-50",
  ],
  [
    "Responsive/container",
    "sm:flex md:grid-cols-2 lg:p-8 max-md:hidden @container @md:flex @max-sm:hidden min-[40rem]:flex",
  ],
  [
    "Dark/motion/media",
    "dark:bg-black motion-reduce:transition-none motion-safe:animate-spin print:hidden contrast-more:border forced-colors:border portrait:hidden pointer-coarse:p-4",
  ],
  [
    "Arbitrary",
    "[mask-type:luminance] bg-[url(/x.png)] text-[length:var(--size)] w-(--sidebar) [--gap:4px] grid-cols-[200px_1fr]",
  ],
  ["Important/negation", "!p-4 p-4! -translate-x-2 *:p-2 **:text-sm"],
  // T-58: the families the audit inventory did not list. Each is measured like the rest.
  [
    "Other families",
    "columns-2 float-right object-cover snap-x snap-mandatory select-none pointer-events-none list-disc decoration-2 supports-[display:grid]:flex sr-only table-fixed cursor-pointer resize appearance-none placeholder:text-red-500 selection:bg-red-500 marker:text-red-500 file:p-2 inert nth-3:bg-red-500 landscape:hidden",
  ],
];

// Exclusions are frozen before any measurement. Everything else stays eligible.
const BROWSER_ONLY = "Print stylesheet selection has no terminal print-document rendering context.";
const BROWSER_ONLY_MASK = "mask-type applies to SVG <mask> elements, which terminals do not have.";
// D-30: font-size, font-family, line-height and letter-spacing are accepted on the cell route
// without effect, so no cell can ever show them; they leave the C3 denominator.
const CELL_NO_OP = (property: string): string =>
  `D-30 cell no-op: ${property} is accepted without effect on the cell route.`;
// D-31: icon fill, form-control accent and caret colours are verified with the C5 components.
const COMPONENT_DEPENDENT = (property: string): string =>
  `D-31 component-dependent: ${property} is verified with the components that use it.`;
// D-32: effects with no cell representation leave the cell matrix; the Kitty route probes them.
const ROUTE_LIMITED = (property: string): string =>
  `D-32 cell route-limited: ${property} has no cell representation.`;
const CELL_ONLY = / cell (?:no-op|route-limited): /u;
// The Kitty probe is a real session on wall time, where no sample of a running transition or
// animation is repeatable; the cell route samples them on the test session's frozen motion clock.
const KITTY_MOTION =
  "Motion is verified on the cell route only: sampling it needs the test session's frozen clock.";
const excluded: Readonly<Record<string, string>> = {
  "print:hidden": BROWSER_ONLY,
  "text-sm": CELL_NO_OP("font-size"),
  "text-xl": CELL_NO_OP("font-size"),
  "text-[length:var(--size)]": CELL_NO_OP("font-size"),
  "**:text-sm": CELL_NO_OP("font-size"),
  "font-mono": CELL_NO_OP("font-family"),
  "tracking-wide": CELL_NO_OP("letter-spacing"),
  "leading-tight": CELL_NO_OP("line-height"),
  "fill-current": COMPONENT_DEPENDENT("fill"),
  "accent-pink-500": COMPONENT_DEPENDENT("accent-color"),
  "caret-blue-500": COMPONENT_DEPENDENT("caret-color"),
  "blur-sm": ROUTE_LIMITED("filter: blur()"),
  "backdrop-blur-md": ROUTE_LIMITED("backdrop-filter"),
  "text-shadow-sm": ROUTE_LIMITED("text-shadow"),
  "mix-blend-multiply": ROUTE_LIMITED("mix-blend-mode"),
  isolate: ROUTE_LIMITED("isolation (only affects blending)"),
  "bg-[url(/x.png)]": ROUTE_LIMITED("background-image: url() (images)"),
  "[mask-type:luminance]": BROWSER_ONLY_MASK,
  // Hit testing is not visible in a frame; test/native-input-hit-authority.test.ts verifies it.
  "pointer-events-none": COMPONENT_DEPENDENT("pointer-events (hit testing)"),
};

// The limitation (docs/limitations.md) behind a row that is not `works`. The development warning
// for the class names the same id.
const WEB_LAYOUT = "SYTUI_LIMIT_ENGINE_WEB_LAYOUT";
const WEB_HINT = "SYTUI_LIMIT_DESIGN_WEB_HINT";
const TRANSFORM = "SYTUI_LIMIT_ENGINE_TRANSFORM";
const PSEUDO = "SYTUI_LIMIT_ENGINE_PSEUDO_ELEMENTS";
const COLOUR = "SYTUI_LIMIT_UNKNOWN_COLOR_UTILITIES";
const TEXT_STYLE = "SYTUI_LIMIT_CELL_TEXT_STYLE";
export const limitIds: Readonly<Record<string, string>> = {
  "columns-2": WEB_LAYOUT,
  "float-right": WEB_LAYOUT,
  "object-cover": WEB_LAYOUT,
  "snap-x": WEB_LAYOUT,
  "snap-mandatory": WEB_LAYOUT,
  "list-disc": WEB_LAYOUT,
  "table-fixed": WEB_LAYOUT,
  "sr-only": WEB_LAYOUT,
  "select-none": WEB_HINT,
  resize: WEB_HINT,
  "appearance-none": WEB_HINT,
  "cursor-pointer": "SYTUI_LIMIT_ENGINE_POINTER_SHAPE",
  "decoration-2": "SYTUI_LIMIT_ENGINE_TEXT_DECORATION",
  "placeholder:text-red-500": PSEUDO,
  "selection:bg-red-500": PSEUDO,
  "marker:text-red-500": PSEUDO,
  "file:p-2": PSEUDO,
  "nth-3:bg-red-500": "SYTUI_LIMIT_ENGINE_NTH_CHILD",
  inert: "SYTUI_LIMIT_UNKNOWN_FAMILIES",
  "supports-[display:grid]:flex": "SYTUI_LIMIT_UNKNOWN_FAMILIES",
  "rotate-45": TRANSFORM,
  "skew-x-3": TRANSFORM,
  "origin-center": TRANSFORM,
  "transform-gpu": TRANSFORM,
  "perspective-normal": TRANSFORM,
  "rotate-x-12": TRANSFORM,
  "blur-sm": "SYTUI_LIMIT_CELL_FILTER",
  "backdrop-blur-md": "SYTUI_LIMIT_CELL_FILTER",
  "mix-blend-multiply": "SYTUI_LIMIT_CELL_BLEND",
  isolate: "SYTUI_LIMIT_CELL_BLEND",
  "text-shadow-sm": "SYTUI_LIMIT_CELL_SHADOW_TEXT",
  "drop-shadow-md": "SYTUI_LIMIT_DESIGN_SHADOW_DROP",
  "bg-[url(/x.png)]": "SYTUI_LIMIT_CELL_IMAGE_BACKGROUND",
  "starting:opacity-0": "SYTUI_LIMIT_ENGINE_MOTION_STARTING",
  "leading-tight": TEXT_STYLE,
  "tracking-wide": TEXT_STYLE,
  "fill-current": COLOUR,
  "accent-pink-500": COLOUR,
  "caret-blue-500": COLOUR,
};

/** Why the Kitty probe leaves a row out: no terminal has it, or only a frozen clock can sample it. */
function kittyExclusion(category: string, className: string): string | null {
  const reason = excluded[className];
  if (reason !== undefined && !CELL_ONLY.test(reason)) return reason;
  const motion =
    category === "Transitions" || category === "Animations" || className.startsWith("motion-");
  return motion ? KITTY_MOTION : null;
}

export const inventory = Object.freeze(
  families
    .flatMap(([category, candidates]) =>
      candidates.split(" ").map((className) => ({ category, className })),
    )
    .map((row, id) =>
      Object.freeze({
        id,
        ...row,
        /** Why the cell probe leaves the row out, or null. */
        exclusion: excluded[row.className] ?? null,
        kittyExclusion: kittyExclusion(row.category, row.className),
        limit: limitIds[row.className] ?? null,
      }),
    ),
);
