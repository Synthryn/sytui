/** Small CSS selector parser: just enough structure for specificity and condition mapping. */
import { at } from "../runtime/indexed.ts";
import { unreachable } from "../runtime/unreachable.ts";

export type Simple =
  | { t: "class" | "id" | "type"; name: string }
  | { t: "univ" | "nest" }
  | { t: "attr"; name: string; op: string; value: string }
  | { t: "pseudo"; name: string; element: boolean; args: Complex[] | undefined; raw: string };
export type Compound = Simple[];
export interface Complex {
  parts: Compound[];
  /** combs[i] sits between parts[i] and parts[i + 1]: " ", ">", "+" or "~". */
  combs: string[];
  /** Leading combinator of a relative selector (`:has(> x)`); absent otherwise. */
  lead?: string;
}

const SELECTOR_PSEUDOS: Record<string, true> = {
  is: true,
  where: true,
  not: true,
  has: true,
  matches: true,
  "-webkit-any": true,
  "-moz-any": true,
};
const STOP = " \t\n\r\f.#[:>+~,)(*&|";
const HEX = /^[0-9a-fA-F]$/u;

class SelectorSyntaxError extends Error {}

/** Resolves CSS escapes of an identifier body. */
export function unescapeIdent(text: string): string {
  if (!text.includes("\\")) return text;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c !== "\\") {
      out += c;
      continue;
    }
    let j = i + 1;
    while (j < text.length && j - i - 1 < 6 && HEX.test(text.charAt(j))) j++;
    if (j > i + 1) {
      out += String.fromCodePoint(Number.parseInt(text.slice(i + 1, j), 16) || 0xfffd);
      if (/^\s$/u.test(text[j] ?? "x")) j++;
      i = j - 1;
    } else {
      out += text[i + 1] ?? "";
      i++;
    }
  }
  return out;
}

class Parser {
  readonly src: string;
  i = 0;
  constructor(src: string) {
    this.src = src;
  }
  /** Advances over one identifier character, or one whole CSS escape sequence. */
  private skipUnit(): void {
    if (this.src[this.i++] !== "\\") return;
    let digits = 0;
    while (digits < 6 && HEX.test(this.src[this.i] ?? "")) {
      this.i++;
      digits++;
    }
    if (digits === 0) this.i++;
    else if (/^\s$/u.test(this.src[this.i] ?? "x")) this.i++;
  }
  ident(): string {
    const start = this.i;
    while (this.i < this.src.length && !STOP.includes(this.src.charAt(this.i))) {
      this.skipUnit();
    }
    return unescapeIdent(this.src.slice(start, this.i));
  }
  balanced(): string {
    const start = this.i;
    let depth = 1;
    let quote = "";
    while (this.i < this.src.length) {
      const c = this.src.charAt(this.i);
      if (c === "\\") this.i++;
      else if (quote !== "") {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
      this.i++;
    }
    if (depth !== 0) throw new SelectorSyntaxError("unbalanced parenthesis");
    const raw = this.src.slice(start, this.i);
    this.i++;
    return raw;
  }
  attribute(): Simple {
    const start = this.i;
    let quote = "";
    while (this.i < this.src.length) {
      const c = this.src.charAt(this.i);
      if (c === "\\") this.i++;
      else if (quote !== "") {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "]") break;
      this.i++;
    }
    if (this.src[this.i] !== "]") throw new SelectorSyntaxError("unterminated attribute");
    const body = this.src.slice(start, this.i);
    this.i++;
    const m =
      /^\s*([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s\]]+)\s*([iIsS])?)?\s*$/u.exec(
        body,
      );
    if (m === null) throw new SelectorSyntaxError("bad attribute selector");
    let value = m[3] ?? "";
    const quoted = value.startsWith('"') || value.startsWith("'");
    value = unescapeIdent(quoted ? value.slice(1, -1) : value);
    // A case flag changes matching semantics; keep it visible to the mapper.
    return {
      t: "attr",
      name: unescapeIdent(at(m, 1)),
      op: (m[2] ?? "") + (m[4] ?? ""),
      value,
    };
  }
  pseudo(): Simple {
    const element = this.src[this.i] === ":";
    if (element) this.i++;
    const name = this.ident().toLowerCase();
    if (name === "") throw new SelectorSyntaxError("empty pseudo");
    let args: Complex[] | undefined;
    let raw = "";
    if (this.src[this.i] === "(") {
      this.i++;
      if (!element && Object.hasOwn(SELECTOR_PSEUDOS, name)) args = this.list(true);
      else raw = this.balanced();
    }
    return { t: "pseudo", name, element, args, raw };
  }
  simple(c: string): Simple {
    if (c === "(" || c === "|") throw new SelectorSyntaxError(`unexpected ${c}`);
    if (".#[*&:".includes(c)) this.i++;
    switch (c) {
      case ".":
        return { t: "class", name: this.ident() };
      case "#":
        return { t: "id", name: this.ident() };
      case "[":
        return this.attribute();
      case "*":
        return { t: "univ" };
      case "&":
        return { t: "nest" };
      case ":":
        return this.pseudo();
      default: {
        const name = this.ident();
        if (name === "") throw new SelectorSyntaxError("empty identifier");
        return { t: "type", name };
      }
    }
  }
  list(nested: boolean): Complex[] {
    const out: Complex[] = [];
    let complex: Complex = { parts: [], combs: [] };
    let compound: Compound = [];
    let pending = "";
    const endCompound = (): void => {
      if (compound.length === 0) return;
      if (complex.parts.length > 0) complex.combs.push(pending === "" ? " " : pending);
      else if (pending !== "") complex.lead = pending;
      complex.parts.push(compound);
      compound = [];
      pending = "";
    };
    for (;;) {
      if (this.i >= this.src.length) {
        if (nested) throw new SelectorSyntaxError("unbalanced parenthesis");
        break;
      }
      const c = this.src.charAt(this.i);
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
        this.i++;
        endCompound();
        if (complex.parts.length > 0 && pending === "") pending = " ";
      } else if (c === ">" || c === "+" || c === "~") {
        this.i++;
        endCompound();
        pending = c;
      } else if (c === ",") {
        this.i++;
        endCompound();
        if (complex.parts.length > 0) out.push(complex);
        complex = { parts: [], combs: [] };
        pending = "";
      } else if (c === ")") {
        if (!nested) throw new SelectorSyntaxError("unexpected )");
        this.i++;
        endCompound();
        if (complex.parts.length > 0) out.push(complex);
        return out;
      } else {
        compound.push(this.simple(c));
      }
    }
    endCompound();
    if (complex.parts.length > 0) out.push(complex);
    return out;
  }
}

export function parseSelectorList(source: string): Complex[] {
  return new Parser(source).list(false);
}

export type Specificity = [number, number, number];

function max(a: Specificity, b: Specificity): Specificity {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return at(a, i) > at(b, i) ? a : b;
  }
  return a;
}

function simpleSpecificity(s: Simple): Specificity {
  switch (s.t) {
    case "id":
      return [1, 0, 0];
    case "class":
    case "attr":
      return [0, 1, 0];
    case "type":
      return [0, 0, 1];
    case "univ":
    case "nest":
      return [0, 0, 0];
    case "pseudo": {
      if (s.element) return [0, 0, 1];
      if (s.name === "where") return [0, 0, 0];
      if (s.args !== undefined) {
        let best: Specificity = [0, 0, 0];
        for (const arg of s.args) best = max(best, complexSpecificity(arg));
        return best;
      }
      return [0, 1, 0];
    }
    default:
      return unreachable(s);
  }
}

export function complexSpecificity(c: Complex): Specificity {
  const sum: Specificity = [0, 0, 0];
  for (const compound of c.parts) {
    for (const simple of compound) {
      const s = simpleSpecificity(simple);
      sum[0] += s[0];
      sum[1] += s[1];
      sum[2] += s[2];
    }
  }
  return sum;
}
