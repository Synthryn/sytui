import {
  copyElementMetadata,
  hasViewportElementFactory,
} from "@sytui/jsx/_internal/semantic-projection";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import {
  createElement,
  createViewportElement,
  resolveViewportElement,
  inputControllerMetadataFor,
  Text as NativeText,
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { isSemanticRole } from "@sytui/spec";
import { Button, Text } from "./controls.ts";
import {
  disableBindings,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
} from "./component-helpers.ts";
import { applyPartStyle, boundedComponentId, cleanProps } from "./component-utils.ts";
import { mergeUIClassName } from "./theme.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";

const MAX_FORM_LABEL_LENGTH = 4_096;
const MAX_FORM_DESCRIPTION_LENGTH = 16_384;
const MAX_FORM_ERROR_LENGTH = 16_384;

export interface FormProps extends UICommonProps {
  readonly label?: string;
  readonly description?: string;
  readonly error?: string;
  readonly invalid?: boolean;
  readonly disabled?: boolean;
  readonly submitLabel?: string;
  readonly submitCommandId?: string;
  /** Replace the default submit button; custom controls own their bindings. */
  readonly submit?: UIChild;
}

export interface FormFieldProps extends UICommonProps {
  readonly label: string;
  readonly description?: string;
  readonly help?: string;
  readonly required?: boolean;
  readonly error?: string;
  readonly warning?: string;
  readonly success?: string;
  /** A pending message, or `true` for the default checking message. */
  readonly pending?: string | boolean;
  readonly invalid?: boolean;
  readonly disabled?: boolean;
  readonly partStyles?: FormFieldPartStyles;
}

/** Caller-owned styling for the field and its semantic presentation parts. */
export type FormFieldPartStyles = UIPartStyles<
  | "root"
  | "label"
  | "control"
  | "description"
  | "help"
  | "error"
  | "warning"
  | "success"
  | "pending"
>;

/** A controlled, semantic form surface with a portable submit action. */
export const Form: CatalogueComponent<FormProps> = (props: FormProps): UIElement => {
  const {
    children,
    label: sourceLabel,
    description,
    error,
    invalid = false,
    disabled = false,
    submitLabel: sourceSubmitLabel,
    submitCommandId = "form.submit",
    submit,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FORM_LABEL_LENGTH, "form");
  const submitLabel = boundedText(sourceSubmitLabel, MAX_FORM_LABEL_LENGTH, "submit");
  const semanticError = boundedOptional(error, MAX_FORM_ERROR_LENGTH);
  const effectiveDisabled = disabled || rest.style?.interaction?.disabled === true;
  const isInvalid = invalid || semanticError !== undefined;
  const content: UIChild[] = [
    Text({ text: label, tone: isInvalid ? "danger" : effectiveDisabled ? "muted" : "default" }),
  ];
  const descriptionText = boundedOptional(description, MAX_FORM_DESCRIPTION_LENGTH);
  if (descriptionText !== undefined) content.push(Text({ text: descriptionText, tone: "muted" }));
  if (children !== undefined) content.push(children);
  content.push(
    submit === undefined
      ? Button({
          label: submitLabel,
          commandId: submitCommandId,
          disabled: effectiveDisabled,
          children: Text({ text: submitLabel }),
        })
      : submit,
  );
  if (semanticError !== undefined) content.push(formError(label, semanticError));

  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          width: rest.style?.layout?.width ?? { kind: "fraction", weight: 1 },
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        { disabled: effectiveDisabled, focusable: false },
      ),
      semantics: surfaceSemantics(
        rest.semantics,
        label,
        descriptionText,
        semanticError,
        effectiveDisabled,
        "form",
      ),
      bindings: effectiveDisabled ? disableBindings(bindings) : bindings,
    }),
  );
};

/** Groups controls with stable label, help, and validation associations. */
export const FormField: CatalogueComponent<FormFieldProps> = (props: FormFieldProps): UIElement => {
  const {
    children,
    className,
    label: sourceLabel,
    description,
    help,
    required = false,
    error,
    warning,
    success,
    pending = false,
    invalid = false,
    disabled = false,
    bindings,
    partStyles,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FORM_LABEL_LENGTH, "field");
  const descriptionText = boundedOptional(description, MAX_FORM_DESCRIPTION_LENGTH);
  const helpText = boundedOptional(help, MAX_FORM_DESCRIPTION_LENGTH);
  const status: FieldStatus = {
    error: boundedOptional(error, MAX_FORM_ERROR_LENGTH) ?? (invalid ? "invalid" : undefined),
    warning: boundedOptional(warning, MAX_FORM_ERROR_LENGTH),
    success: boundedOptional(success, MAX_FORM_ERROR_LENGTH),
    pending: pendingMessage(pending),
  };
  const ownerId = rest.id ?? implicitOwnerId(label, children);
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const disabledState =
    disabled ||
    rootStyle?.interaction?.disabled === true ||
    rest.semantics?.state?.disabled === true;
  const descriptionForControl = fieldDescription(
    descriptionText,
    helpText,
    required,
    invalid,
    status,
  );
  const presentation = fieldPresentation({
    children,
    description: descriptionText,
    descriptionForControl,
    disabled: disabledState,
    help: helpText,
    label,
    ownerId,
    partStyles,
    required,
    status,
  });
  return NativeView(
    cleanProps({
      ...rest,
      ...(ownerId === undefined ? {} : { id: ownerId }),
      children: presentation.children,
      label,
      className: mergeUIClassName(className, partStyles?.root?.className),
      style: mergeInteraction(
        mergeLayout(rootStyle, {
          direction: "column",
          width: rootStyle?.layout?.width ?? { kind: "fraction", weight: 1 },
          overflow: rootStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: disabledState, focusable: rootStyle?.interaction?.focusable ?? false },
      ),
      semantics: fieldSemantics(
        rest.semantics,
        label,
        descriptionForControl,
        disabledState,
        presentation.relationships,
      ),
      bindings: disabledState ? disableBindings(bindings) : bindings,
    }),
  );
};

interface FieldStatus {
  readonly error: string | undefined;
  readonly warning: string | undefined;
  readonly success: string | undefined;
  readonly pending: string | undefined;
}

type FieldMessageKind = "description" | "help" | "error" | "warning" | "success" | "pending";

interface FieldPresentationInput {
  readonly children: UIChild | undefined;
  readonly description: string | undefined;
  readonly descriptionForControl: string | undefined;
  readonly disabled: boolean;
  readonly help: string | undefined;
  readonly label: string;
  readonly ownerId: UIKey | undefined;
  readonly partStyles: FormFieldPartStyles | undefined;
  readonly required: boolean;
  readonly status: FieldStatus;
}

interface FieldPresentation {
  readonly children: readonly UIElement[];
  readonly relationships: readonly UIKey[];
}

function fieldPresentation(input: FieldPresentationInput): FieldPresentation {
  const targets = messageIds(input.ownerId, input.description, input.help, input.status);
  const controls = childElements(input.children).map((child, index) =>
    enhanceControl(
      child,
      input.ownerId,
      index,
      targets,
      input.disabled,
      input.descriptionForControl,
      input.partStyles?.control,
    ),
  );
  const controlIds = controls.map(idOf).filter(isKey);
  const labelRelations = relations(input.ownerId, controlIds);
  const children: UIElement[] = [fieldLabel(input, labelRelations)];
  if (input.description !== undefined)
    children.push(
      message(
        input.ownerId,
        "description",
        input.label,
        input.description,
        input.partStyles?.description,
        controlIds,
      ),
    );
  if (input.help !== undefined)
    children.push(
      message(input.ownerId, "help", input.label, input.help, input.partStyles?.help, controlIds),
    );
  children.push(...controls, ...statusMessages(input, controlIds));
  return { children, relationships: [...targets, ...controlIds] };
}

function fieldLabel(input: FieldPresentationInput, relationships: readonly UIKey[]): UIElement {
  return applyPartStyle(
    NativeText(
      cleanProps({
        id: suffixedId(input.ownerId, "label"),
        text: input.required ? `${input.label} (required)` : input.label,
        semantics: {
          role: "heading",
          name: input.label,
          ...(input.required ? { description: "required" } : {}),
          ...(relationships.length > 0 ? { relationships } : {}),
        },
        style: input.disabled ? { paint: { foreground: "muted" } } : undefined,
      }),
    ),
    input.partStyles?.label,
  );
}

function statusMessages(input: FieldPresentationInput, controlIds: readonly UIKey[]): UIElement[] {
  return statusEntries(input.status)
    .filter((entry): entry is [FieldMessageKind, string] => entry[1] !== undefined)
    .map(([kind, text]) =>
      message(input.ownerId, kind, input.label, text, input.partStyles?.[kind], controlIds),
    );
}

function statusEntries(status: FieldStatus): readonly [FieldMessageKind, string | undefined][] {
  return [
    ["pending", status.pending],
    ["success", status.success],
    ["warning", status.warning],
    ["error", status.error],
  ];
}

function message(
  ownerId: UIKey | undefined,
  kind: FieldMessageKind,
  label: string,
  text: string,
  part: FormFieldPartStyles[FieldMessageKind],
  controlIds: readonly UIKey[],
): UIElement {
  const relationships = relations(ownerId, controlIds);
  return applyPartStyle(
    NativeText(
      cleanProps({
        id: suffixedId(ownerId, kind),
        text,
        semantics: {
          role: "status",
          name: `${label} ${kind}`.slice(0, MAX_FORM_LABEL_LENGTH),
          value: text,
          live:
            kind === "error"
              ? "assertive"
              : kind === "description" || kind === "help"
                ? "off"
                : "polite",
          ...(relationships.length > 0 ? { relationships } : {}),
        },
        style: messageStyle(kind),
      }),
    ),
    part,
  );
}

function childElements(children: UIChild | undefined): readonly UIElement[] {
  if (children === undefined || children === null || typeof children === "boolean") return [];
  if (Array.isArray(children)) {
    const nested: readonly UIChild[] = children;
    return nested.flatMap((child) => childElements(child));
  }
  if (typeof children === "string" || typeof children === "number" || typeof children === "bigint")
    return [NativeText({ text: String(children) })];
  return isUIElement(children) ? [children] : [];
}

function implicitOwnerId(label: string, children: UIChild | undefined): string | undefined {
  const identities = childElements(children)
    .map((child, index) => ({
      identity: `${String(idOf(child) ?? child.key ?? "")}:${String(index)}`,
      stable: idOf(child) !== undefined || child.key !== null,
    }))
    .filter((entry) => entry.stable)
    .map((entry) => entry.identity);
  return identities.length === 0
    ? undefined
    : boundedComponentId(`sytui:form-field:${label}:${identities.join("|")}`);
}

function enhanceControl(
  child: UIElement,
  ownerId: UIKey | undefined,
  index: number,
  targets: readonly UIKey[],
  disabled: boolean,
  description: string | undefined,
  part: FormFieldPartStyles["control"],
): UIElement {
  const retainViewport = (element: UIElement): UIElement =>
    hasViewportElementFactory(child)
      ? createViewportElement(
          (context) =>
            enhanceControl(
              resolveViewportElement(child, context),
              ownerId,
              index,
              targets,
              disabled,
              description,
              part,
            ),
          undefined,
          child.key,
          element,
        )
      : element;
  const sourceSemantics = semanticsOf(child);
  const id =
    idOf(child) ??
    (inputControllerMetadataFor(child) === undefined
      ? suffixedId(ownerId, `control-${String(index)}`)
      : undefined);
  if (sourceSemantics === undefined && id === undefined)
    return retainViewport(copyElementMetadata(child, applyPartStyle(child, part)));
  const semantics =
    sourceSemantics ??
    ({ role: "region", name: `control ${String(index + 1)}` } satisfies UISemantics);
  const nextRelationships = mergeRelationships(
    semantics.relationships ?? [],
    relations(ownerId, targets),
  );
  const nextSemantics: UISemantics = {
    ...semantics,
    ...(description === undefined
      ? {}
      : { description: joinDescription(semantics.description, description) }),
    ...(nextRelationships.length > 0 ? { relationships: nextRelationships } : {}),
    ...(disabled ? { state: { ...semantics.state, disabled: true } } : {}),
  };
  const next = createElement(
    child.kind,
    cleanProps({
      ...child.props,
      ...(id === undefined ? {} : { id }),
      semantics: nextSemantics,
      style: styleOf(child),
      bindings: disabled ? disableBindings(bindingsOf(child)) : bindingsOf(child),
    }),
    child.children,
    child.key,
  );
  copyElementMetadata(child, next);
  const styled = applyPartStyle(next, part);
  if (!disabled) return retainViewport(copyElementMetadata(child, styled));
  const disabledControl = createElement(
    styled.kind,
    cleanProps({
      ...styled.props,
      style: mergeInteraction(styleOf(styled), { disabled: true, focusable: false }),
      bindings: disableBindings(bindingsOf(styled)),
    }),
    styled.children,
    styled.key,
  );
  return retainViewport(copyElementMetadata(child, disabledControl));
}

function messageIds(
  ownerId: UIKey | undefined,
  description: string | undefined,
  help: string | undefined,
  status: FieldStatus,
): readonly UIKey[] {
  return [
    suffixedId(ownerId, "label"),
    description === undefined ? undefined : suffixedId(ownerId, "description"),
    help === undefined ? undefined : suffixedId(ownerId, "help"),
    status.pending === undefined ? undefined : suffixedId(ownerId, "pending"),
    status.success === undefined ? undefined : suffixedId(ownerId, "success"),
    status.warning === undefined ? undefined : suffixedId(ownerId, "warning"),
    status.error === undefined ? undefined : suffixedId(ownerId, "error"),
  ].filter(isKey);
}

function relations(ownerId: UIKey | undefined, targets: readonly UIKey[]): readonly UIKey[] {
  return mergeRelationships(ownerId === undefined ? [] : [ownerId], targets);
}

function mergeRelationships(
  source: readonly UIKey[],
  additions: readonly UIKey[],
): readonly UIKey[] {
  const values = [...source];
  for (const value of additions)
    if (!values.some((candidate) => String(candidate) === String(value))) values.push(value);
  return values;
}

function isKey(value: UIKey | undefined): value is UIKey {
  return value !== undefined;
}

function isUIElement(value: UIChild): value is UIElement {
  return value !== null && typeof value === "object" && !Array.isArray(value) && "kind" in value;
}

function idOf(element: UIElement): UIKey | undefined {
  const value = element.props.id;
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? value
    : undefined;
}

function semanticsOf(element: UIElement): UISemantics | undefined {
  const value: unknown = element.props.semantics;
  return isSemantics(value) ? value : undefined;
}

function isSemantics(value: unknown): value is UISemantics & Readonly<Record<string, unknown>> {
  return isRecord(value) && typeof value.role === "string" && isSemanticRole(value.role);
}

function styleOf(element: UIElement): UICommonProps["style"] {
  const value: unknown = element.props.style;
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function bindingsOf(element: UIElement): UICommonProps["bindings"] {
  const value = element.props.bindings;
  return Array.isArray(value) ? value : undefined;
}

function fieldSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
  disabled: boolean,
  relationships: readonly UIKey[],
): UISemantics {
  const semanticDescription = joinDescription(source?.description, description);
  return {
    ...source,
    role: "region",
    name: source?.name ?? label,
    ...(semanticDescription === undefined ? {} : { description: semanticDescription }),
    ...(relationships.length > 0
      ? { relationships: mergeRelationships(source?.relationships ?? [], relationships) }
      : {}),
    state: { ...source?.state, disabled },
  };
}

function messageStyle(kind: FieldMessageKind): UICommonProps["style"] {
  if (kind === "error") return { paint: { foreground: "danger", emphasis: ["bold"] } };
  if (kind === "warning") return { paint: { foreground: "warning", emphasis: ["bold"] } };
  if (kind === "success") return { paint: { foreground: "success", emphasis: ["bold"] } };
  if (kind === "pending") return { paint: { foreground: "accent", emphasis: ["dim"] } };
  return { paint: { foreground: "muted" } };
}

function pendingMessage(value: string | boolean): string | undefined {
  if (value === false) return undefined;
  if (value === true) return "checking...";
  return boundedOptional(value, MAX_FORM_ERROR_LENGTH);
}

function fieldDescription(
  description: string | undefined,
  help: string | undefined,
  required: boolean,
  invalid: boolean,
  status: FieldStatus,
): string | undefined {
  return joinDescription(
    description,
    help,
    required ? "required" : undefined,
    invalid && status.error === undefined ? "invalid" : undefined,
    status.pending === undefined ? undefined : `pending: ${status.pending}`,
    status.success === undefined ? undefined : `success: ${status.success}`,
    status.warning === undefined ? undefined : `warning: ${status.warning}`,
    status.error === undefined ? undefined : `error: ${status.error}`,
  );
}

function formError(label: string, error: string): UIElement {
  return NativeText({
    text: error,
    semantics: {
      role: "status",
      name: `${label} error`.slice(0, MAX_FORM_LABEL_LENGTH),
      value: error,
      live: "assertive",
    },
    style: { paint: { foreground: "danger", emphasis: ["bold"] } },
  });
}

function surfaceSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
  error: string | undefined,
  disabled: boolean,
  role: "form" | "region",
): UISemantics {
  const semanticDescription = joinDescription(
    source?.description,
    description,
    error === undefined ? undefined : `error: ${error}`,
  );
  return {
    ...source,
    role,
    name: source?.name ?? label,
    ...(semanticDescription === undefined ? {} : { description: semanticDescription }),
    state: { ...source?.state, disabled },
  };
}

function joinDescription(...values: readonly (string | undefined)[]): string | undefined {
  const parts = values.filter((value): value is string => value !== undefined && value.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}

function boundedOptional(value: string | undefined, maximumLength: number): string | undefined {
  return value === undefined ? undefined : boundedText(value, maximumLength, "");
}

function boundedText(value: string | undefined, maximumLength: number, fallback: string): string {
  if (value === undefined || value.length === 0) return fallback;
  const bounded = value.slice(0, maximumLength);
  const finalCodeUnit = bounded.charCodeAt(bounded.length - 1);
  return finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff ? bounded.slice(0, -1) : bounded;
}
