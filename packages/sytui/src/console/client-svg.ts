const TAGS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "defs",
  "clipPath",
  "mask",
  "rect",
  "circle",
  "ellipse",
  "line",
  "path",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "image",
  "title",
  "desc",
  "linearGradient",
  "radialGradient",
  "stop",
]);
/** What places and paints them. Not among them: `style`, `class`, and what runs or loads something. */
const ATTRIBUTES: ReadonlySet<string> = new Set([
  "id",
  "width",
  "height",
  "viewBox",
  "preserveAspectRatio",
  "transform",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "offset",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-linecap",
  "stroke-linejoin",
  "stop-color",
  "stop-opacity",
  "opacity",
  "clip-path",
  "clip-rule",
  "mask",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-anchor",
  "text-decoration",
  "textLength",
  "lengthAdjust",
]);
const TAG = /<\/?([A-Za-z]+)((?:\s+[\w:-]+="[^"<]*")*)\s*\/?>/gu;
const ATTRIBUTE = /([\w:-]+)="([^"]*)"/gu;
const PICTURE = /^(?:#|data:image\/(?:png|jpeg|gif|webp);base64,)/u;
/** The start of a function that is neither a colour, a transform nor a part of the same picture. */
const OTHER_FUNCTION =
  /\((?<!(?:^|[\s,])(?:rgba?|hsla?|oklab|oklch|translate|scale|rotate|skewX|skewY|matrix)\()(?<!(?:^|\s)url\((?=#))/iu;
/** A CSS escape, or a character reference other than those text needs: both can spell a function. */
const SPELLED = /\\|&(?!(?:amp|lt|gt|quot);)/u;

/**
 * Whether `picture` only draws. A browser opens the file with the user's rights, so a script, a
 * link to another file or an address to load makes it unfit.
 */
export function onlyDraws(picture: string): boolean {
  if (!picture.startsWith("<svg")) return false;
  let end = 0;
  for (const tag of picture.matchAll(TAG)) {
    const [whole, name = "", attributes = ""] = tag;
    if (picture.slice(end, tag.index).includes("<") || !TAGS.has(name)) return false;
    for (const [, attribute = "", value = ""] of attributes.matchAll(ATTRIBUTE)) {
      if (!isHarmless(attribute, value)) return false;
    }
    end = tag.index + whole.length;
  }
  return !picture.slice(end).includes("<");
}

function isHarmless(attribute: string, value: string): boolean {
  if (attribute === "xmlns") return value === "http://www.w3.org/2000/svg";
  if (attribute === "href") return PICTURE.test(value);
  return ATTRIBUTES.has(attribute) && !OTHER_FUNCTION.test(value) && !SPELLED.test(value);
}
