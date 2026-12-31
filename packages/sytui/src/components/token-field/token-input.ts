import { createElement, useContext, useState, type ReactElement } from "react";
import type { Key } from "react-stately";
import { omitUndefined } from "../../runtime/optional.ts";
import { isPointerOver } from "../../react/index.ts";
import { Button } from "../button/button.ts";
import { FormStateContext } from "../form/form-context.ts";
import { Icon } from "../icon/icon.ts";
import { ControlSizeContext, useControl, type TextSize } from "../shared/control.ts";
import type { KeyboardEvent, PointerEvent } from "../shared/events.ts";
import { FieldGroupContext, fieldBox } from "../shared/field-surface.ts";
import { useHover } from "../shared/hover.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useEvent, useHandleRef } from "../shared/utils.ts";
import { Tag } from "../tag-group/tag.ts";
import { TagGroup } from "../tag-group/tag-group.ts";
import { TagList } from "../tag-group/tag-list.ts";
import { Input } from "../text-field/input.ts";
import { TokenFieldContext, type TokenFieldState } from "./token-field.ts";

export interface TokenInputRenderProps extends RenderValues {
  isHovered: boolean;
  isFocusWithin: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
}

export interface TokenInputProps extends Pick<
  RenderProps<TokenInputRenderProps>,
  "className" | "style"
> {
  id?: string;
  placeholder?: string;
  /** The height of the box while its tokens fit one line; it grows as they wrap. */
  size?: TextSize;
  autoFocus?: boolean;
}

interface Token {
  readonly id: string;
}

function TokenList(props: { state: TokenFieldState }): ReactElement {
  const { state } = props;
  const { "aria-label": label, "aria-labelledby": labelledby } = state.field.fieldProps;
  const removable = !state.isDisabled && !state.isReadOnly;
  return createElement(
    TagGroup,
    {
      ...(label === undefined ? {} : { "aria-label": label }),
      ...(labelledby === undefined ? {} : { "aria-labelledby": labelledby }),
      className: "min-w-0 max-w-full",
      ...(removable ? { onRemove: (keys: Set<Key>) => state.remove(keys) } : {}),
      ...(state.isDisabled ? { disabledKeys: state.tokens } : {}),
    },
    createElement(TagList<Token>, {
      items: state.tokens.map((id) => ({ id })),
      dependencies: [removable],
      children: (token: Token) =>
        createElement(
          Tag,
          { id: token.id, textValue: token.id, className: "max-w-full" },
          createElement("span", { className: "truncate" }, token.id),
          removable
            ? createElement(Button, { slot: "remove" }, createElement(Icon, { name: "close" }))
            : null,
        ),
    }),
  );
}

/** The box of a `TokenField`: its tokens, then the text input, wrapping onto more rows as needed. */
export function TokenInput(props: TokenInputProps): ReactElement {
  const state = useContext(TokenFieldContext);
  if (state === null) throw new Error("A TokenInput belongs inside a TokenField");
  const form = useContext(FormStateContext);
  const control = useControl(props.size);
  const [typing, setTyping] = useState(false);
  const tags = useHandleRef();
  const [within, setWithin] = useState(false);
  // Padding moves both rows alike, so it never changes what is measured here.
  const [wrapped, setWrapped] = useState(false);
  const { hoverProps, isHovered } = useHover({ isDisabled: state.isDisabled });
  const { isDisabled, isInvalid, isReadOnly, isRequired, field } = state;
  const values: TokenInputRenderProps = {
    isHovered,
    isFocusWithin: within && !isDisabled,
    isDisabled,
    isInvalid,
    isReadOnly,
    isRequired,
  };
  // Wrapped rows of tokens keep clear of the edge; one row is padded to the height of the box anyway,
  // but for a small box, which is as high as its one row.
  const inset =
    control.drawing !== "cells" && (control.size !== "small" || wrapped) ? " py-2" : "";
  const box = `${control.box.replace(/(?<=^| )h-/u, "min-h-")}${inset}`;
  // One row of cells fills for focus only while the text has it: a focused token shows its own. The
  // box itself is never focused, so the other focus variant draws nothing on it.
  const textAway = control.drawing === "cells" && control.size === "small" && !typing;
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: `${fieldBox({ ...control, box }, textAway ? "data-[focus-visible]" : "focus-within")} flex flex-row flex-wrap gap-1 min-w-[12ch]`,
    hasCaret: true,
  });
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.modifiers.length > 0 || isDisabled) return;
    if (event.key === "Enter") {
      // With nothing typed, Enter submits the form as in any text field.
      if (!state.commit()) form?.submit();
    } else if (event.key === "Backspace" && state.draft === "") {
      const last = state.tokens.at(-1);
      if (last === undefined) return;
      state.remove(new Set([last]));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  // A press beside the tokens lands in the text, as on the padding of a browser input.
  const onPointerDown = useEvent((event: PointerEvent) => {
    if (!isPointerOver(tags.current, event)) field.context.focusControl();
  });
  const onFocusWithin = useEvent(() => setWithin(true));
  // Leaving the field makes a token of what was typed, so a submit button does not lose it.
  const onBlurWithin = useEvent(() => {
    setWithin(false);
    state.commit();
  });
  const onLayoutChange = useEvent(() => {
    const list = tags.current?.getRect();
    const text = field.context.controlElement()?.getRect();
    setWrapped(!!list && !!text && (list.height > 1 || text.row > list.row));
  });
  const onTextFocus = useEvent(() => setTyping(true));
  const onTextBlur = useEvent(() => setTyping(false));
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      ...resolved,
      ...hoverProps,
      onFocusWithin,
      onBlurWithin,
      onLayoutChange,
      ...(isDisabled ? {} : { onPointerDown }),
    }),
    createElement(
      ControlSizeContext.Provider,
      { value: "small" },
      state.tokens.length === 0
        ? null
        : createElement(
            "div",
            { ref: tags, className: "flex min-w-0 max-w-full" },
            createElement(TokenList, { state }),
          ),
    ),
    createElement(
      FieldGroupContext.Provider,
      { value: true },
      createElement(
        Input,
        omitUndefined({
          ...field.fieldProps,
          // The box's size: a small one fills for focus and error, which its placeholder must be read on.
          size: control.size === "icon" ? "default" : control.size,
          value: state.draft,
          onChange: state.edit,
          onKeyDown,
          onFocus: onTextFocus,
          onBlur: onTextBlur,
          isDisabled,
          isReadOnly,
          isRequired,
          isInvalid,
          placeholder: props.placeholder,
          autoFocus: props.autoFocus,
        }),
      ),
    ),
  );
}
