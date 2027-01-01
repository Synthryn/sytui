export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  text: string;
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
};
const TOKEN = /<\/([a-zA-Z]+)>|<([a-zA-Z]+)((?: [a-zA-Z-]+="[^"<]*")*)(\/?)>|([^<]+)/uy;

function unescape(text: string): string {
  if (text.includes("]]>")) throw new Error("`]]>` in text");
  return text.replace(/&[^;&]*;?/gu, (entity) => {
    const plain = ENTITIES[entity];
    if (plain === undefined) throw new Error(`not an entity: ${entity}`);
    return plain;
  });
}

/** The elements of a document in order. Throws for anything but elements, attributes and text. */
export function parseXml(source: string): readonly XmlElement[] {
  const elements: XmlElement[] = [];
  const open: XmlElement[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (match === null) throw new Error(`not XML at ${String(at)}: ${source.slice(at, at + 60)}`);
    const [, closed, name, attributes = "", empty, text] = match;
    if (text !== undefined) {
      const around = open.at(-1);
      if (around === undefined) throw new Error("text outside the document");
      around.text += unescape(text);
    } else if (closed !== undefined) {
      if (open.pop()?.name !== closed) throw new Error(`</${closed}> closes nothing`);
    } else if (name !== undefined) {
      if (open.length === 0 && elements.length > 0) throw new Error("two documents");
      const pairs = [...attributes.matchAll(/ ([a-zA-Z-]+)="([^"]*)"/gu)];
      const element = {
        name,
        attributes: new Map(pairs.map(([, key = "", value = ""]) => [key, unescape(value)])),
        text: "",
      };
      elements.push(element);
      if (empty === "") open.push(element);
    }
  }
  if (open.length > 0) throw new Error("an element is left open");
  return elements;
}
