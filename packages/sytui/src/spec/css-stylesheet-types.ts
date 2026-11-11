import type { CssToken } from "./css-syntax.ts";
import type { CssTypedDeclaration } from "./css-values.ts";
import type { CssSourceMap } from "./css-source-map.ts";

export interface CssSourceRange {
  readonly start: number;
  readonly end: number;
}

export interface CssSelector extends CssSourceRange {
  readonly kind: "selector";
  readonly raw: string;
  readonly tokens: readonly CssToken[];
  readonly nested: boolean;
}

export interface CssSelectorList extends CssSourceRange {
  readonly kind: "selector-list";
  readonly raw: string;
  readonly selectors: readonly CssSelector[];
}

export interface CssAtRulePrelude extends CssSourceRange {
  readonly kind: "at-rule-prelude";
  readonly raw: string;
  readonly tokens: readonly CssToken[];
}

export interface CssCommentNode extends CssSourceRange {
  readonly kind: "comment";
  readonly raw: string;
  readonly value: string;
}

export interface CssDeclarationNode extends CssSourceRange {
  readonly kind: "declaration";
  readonly declaration: CssTypedDeclaration;
}

export type CssKnownAtRule =
  | "media"
  | "container"
  | "supports"
  | "layer"
  | "theme"
  | "utility"
  | "keyframes";

export interface CssStyleRule extends CssSourceRange {
  readonly kind: "style-rule";
  readonly selector: CssSelectorList;
  readonly block: CssRuleBlock;
}

export interface CssAtRule extends CssSourceRange {
  readonly kind: "at-rule";
  readonly atRule: CssKnownAtRule;
  readonly name: string;
  readonly rawName: string;
  readonly prelude: CssAtRulePrelude;
  readonly block: CssRuleBlock | null;
}

export interface CssKeyframeRule extends CssSourceRange {
  readonly kind: "keyframe";
  readonly selector: CssSelectorList;
  readonly block: CssRuleBlock;
}

export type CssStylesheetNode = CssStyleRule | CssAtRule | CssCommentNode;

export type CssBlockItem =
  | CssDeclarationNode
  | CssStyleRule
  | CssAtRule
  | CssKeyframeRule
  | CssCommentNode;

export interface CssRuleBlock extends CssSourceRange {
  readonly kind: "block";
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly items: readonly CssBlockItem[];
  readonly declarations: readonly CssTypedDeclaration[];
  readonly rules: readonly (CssStyleRule | CssAtRule | CssKeyframeRule)[];
  readonly comments: readonly CssCommentNode[];
}

export interface CssStylesheet extends CssSourceRange {
  readonly kind: "stylesheet";
  readonly source: string;
  readonly bytes: number;
  readonly sourceMap: CssSourceMap;
  readonly nodes: readonly CssStylesheetNode[];
  readonly rules: readonly (CssStyleRule | CssAtRule)[];
  readonly comments: readonly CssCommentNode[];
}
