import type { UIElement, UIStyle } from "@sytui/jsx";
import { Text, Button, type TextProps } from "../../dist/index.js";

declare const style: UIStyle | undefined;
declare const flag: boolean;
const styled: Pick<TextProps, "style"> = { style: style ?? {} };
const maybe: { readonly style?: UIStyle } = flag ? { style: {} } : {};
const cond = flag ? { style: {} } : {};

export const optionalAnnotated: UIElement = <Text text="a" {...maybe} />;
export const conditionalInline: UIElement = <Text text="a" {...(flag ? { style: {} } : {})} />;
export const conditionalVariable: UIElement = <Text text="a" {...cond} />;
export const conditionalAnd: UIElement = <Text text="a" {...(flag && { style: {} })} />;
export const picked: UIElement = <Text text="a" {...styled} />;
export const button: UIElement = <Button label="b" {...(flag ? { style: {} } : {})} />;

// @ts-expect-error Invalid style values stay rejected.
export const badStyle: UIElement = <Text text="a" {...(flag ? { style: 3 } : {})} />;
// @ts-expect-error Unknown props stay rejected.
export const unknown: UIElement = <Text text="a" {...(flag ? { nope: 1 } : {})} />;
