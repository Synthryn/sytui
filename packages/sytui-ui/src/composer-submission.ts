import { View as NativeView, type UIElement, type UIStyle } from "@sytui/jsx";
import { actionBindings, applyPartStyle } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { cells, fraction } from "./component-helpers.ts";
import type { UIPartStyle } from "./component-types.ts";
import { MAX_COMPOSER_LABEL_LENGTH } from "./composer-model.ts";
import { boundedText } from "./composer-validation.ts";

function controlStyle(width: ReturnType<typeof fraction>): UIStyle {
  return {
    layout: {
      direction: "row",
      width,
      height: cells(1),
      padding: 0,
      overflow: "clip",
    },
    interaction: { focusable: false },
  };
}

export function controlsSurface(options: {
  readonly cancelCommandId: string;
  readonly cancelLabel: string | undefined;
  readonly disabled: boolean;
  readonly isLoading: boolean;
  readonly label: string;
  readonly showCancel: boolean;
  readonly submitCommandId: string;
  readonly submitLabel: string;
  readonly partStyle: UIPartStyle | undefined;
  readonly submitPartStyle: UIPartStyle | undefined;
  readonly cancelPartStyle: UIPartStyle | undefined;
}): UIElement {
  const submitLabel = boundedText(options.submitLabel, MAX_COMPOSER_LABEL_LENGTH, "send");
  const cancelLabel = boundedText(
    options.cancelLabel,
    MAX_COMPOSER_LABEL_LENGTH,
    options.isLoading ? "stop" : "cancel",
  );
  const submitDisabled = options.disabled || options.isLoading;
  const submit = Button({
    label: submitLabel,
    commandId: options.submitCommandId,
    disabled: submitDisabled,
    bindings: actionBindings(
      options.submitCommandId,
      `${submitLabel} ${options.label}`,
      submitDisabled,
      ["Enter", " "],
    ),
    style: controlStyle(fraction(2)),
    ...(options.submitPartStyle === undefined
      ? {}
      : { partStyles: { root: options.submitPartStyle } }),
    children: Text({ text: submitLabel }),
  });
  const controls: UIElement[] = [submit];
  if (options.showCancel && options.isLoading) {
    const cancel = Button({
      label: cancelLabel,
      commandId: options.cancelCommandId,
      disabled: options.disabled,
      bindings: actionBindings(
        options.cancelCommandId,
        `${cancelLabel} ${options.label}`,
        options.disabled,
        ["Escape"],
      ),
      style: controlStyle(fraction(1)),
      ...(options.cancelPartStyle === undefined
        ? {}
        : { partStyles: { root: options.cancelPartStyle } }),
      children: Text({ text: cancelLabel }),
    });
    controls.push(cancel);
  }
  const surface = NativeView({
    children: controls,
    label: `${options.label} actions`,
    style: {
      layout: {
        direction: "row",
        width: fraction(1),
        height: cells(1),
        gap: 1,
        padding: 0,
        overflow: "clip",
      },
    },
    semantics: {
      role: "region",
      name: `${options.label} actions`,
      value: options.isLoading ? "loading" : "ready",
    },
  });
  return applyPartStyle(surface, options.partStyle);
}
