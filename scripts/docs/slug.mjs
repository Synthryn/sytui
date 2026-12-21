/** Heading anchor shared by the link checker and the site renderer, so both agree. */
export function slug(heading) {
  return heading
    .replace(/`/gu, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\s-]/gu, "")
    .trim()
    .replace(/[\s-]+/gu, "-");
}
