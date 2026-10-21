import * as React from "react";
import type { Key, ReactElement, ReactNode } from "react";
import * as Native from "@sytui/ui";
import type { UIActionHandler, UICommonProps, UIElement } from "@sytui/jsx";
import { catalogueText } from "./catalogue-text.ts";

/** Native declarations remain the only source of component prop shapes. */
export type ReactCatalogueProps<Props extends object> = Omit<Props, "children"> & {
  readonly children?: "children" extends keyof Props ? ReactNode : never;
  readonly key?: Key;
  readonly onAction?: UIActionHandler;
};

export type ReactCatalogueComponent<Props extends object> = <
  Input extends ReactCatalogueProps<Props> & {
    readonly [Name in Exclude<keyof Input, keyof ReactCatalogueProps<Props>>]: never;
  },
>(
  props: Input,
) => ReactElement;

/** Erase only the registry transport type; public bindings retain native props. */
export function nativeBinding<Props extends object>(
  factory: (props: Props) => UIElement,
): (props: UICommonProps & Partial<Props>) => UIElement {
  return (props) => factory(props as Props);
}
export const catalogueBindings = {
  Box: Native.Box,
  Breadcrumb: nativeBinding<Native.BreadcrumbProps>(Native.Breadcrumb),
  Button: Native.Button,
  Checkbox: nativeBinding<Native.CheckboxProps>(Native.Checkbox),
  Column: Native.Column,
  Composer: nativeBinding<Native.ComposerProps>(Native.Composer),
  DocumentEditor: nativeBinding<Native.DocumentEditorViewProps>(Native.DocumentEditor),
  Editor: nativeBinding<Native.EditorProps>(Native.Editor),
  EmptyState: Native.EmptyState,
  FailureState: Native.FailureState,
  Focusable: Native.Focusable,
  Form: nativeBinding<Native.FormProps>(Native.Form),
  FormField: nativeBinding<Native.FormFieldProps>(Native.FormField),
  Input: nativeBinding<Native.InputProps>(Native.Input),
  LoadingState: Native.LoadingState,
  Panel: Native.Panel,
  Radio: nativeBinding<Native.RadioProps>(Native.Radio),
  Row: Native.Row,
  SecretInput: nativeBinding<Native.SecretInputProps>(Native.SecretInput),
  Sidebar: Native.Sidebar,
  Slider: nativeBinding<Native.SliderProps>(Native.Slider),
  Spacer: ({ children: _children, ...props }: UICommonProps): UIElement => Native.Spacer(props),
  Spinner: Native.Spinner,
  Stack: Native.Stack,
  StatusState: nativeBinding<Native.StatusStateProps>(Native.StatusState),
  Switch: nativeBinding<Native.SwitchProps>(Native.Switch),
  Text: catalogueText,
  ThemePreview: nativeBinding<Native.ThemePreviewProps>(Native.ThemePreview),
} satisfies Readonly<Record<string, (props: UICommonProps) => UIElement>>;

export type CatalogueBindingName = keyof typeof catalogueBindings;
export const CATALOGUE_HOST = "sytui-catalogue";
export const CATALOGUE_SLOT = "sytui-catalogue-slot";

function bind<Props extends object>(
  name: CatalogueBindingName,
  slots: readonly (keyof ReactCatalogueProps<Props> & string)[] = [],
): ReactCatalogueComponent<Props> {
  return (props: ReactCatalogueProps<Props>): ReactElement => {
    const { children, onAction, ...componentProps } = props;
    Reflect.deleteProperty(componentProps, "key");
    const controller = "controller" in componentProps ? componentProps.controller : undefined;
    for (const slot of slots) Reflect.deleteProperty(componentProps, slot);
    return React.createElement(
      CATALOGUE_HOST,
      { componentName: name, componentProps, controller, onAction },
      children,
      ...slots
        .filter((slot) => props[slot] !== undefined)
        .map((slot) =>
          React.createElement(
            CATALOGUE_SLOT,
            { key: slot, slotName: slot },
            props[slot] as ReactNode,
          ),
        ),
    );
  };
}

export const Box = bind<Native.BoxProps>("Box");
export const Breadcrumb = bind<Native.BreadcrumbProps>("Breadcrumb");
export const Button = bind<Native.ButtonProps>("Button");
export const Checkbox = bind<Native.CheckboxProps>("Checkbox");
export const Column = bind<Native.ColumnProps>("Column");
export const Composer = bind<
  Omit<Native.ComposerProps, "attachments"> & {
    readonly attachments?: ReactNode;
  }
>("Composer", ["attachments"]);
export const DocumentEditor = bind<Native.DocumentEditorViewProps>("DocumentEditor");
export const Editor = bind<Native.EditorProps>("Editor");
export const EmptyState = bind<Native.EmptyStateProps>("EmptyState");
export const FailureState = bind<Native.FailureStateProps>("FailureState");
export const Focusable = bind<Native.FocusableProps>("Focusable");
export const Form = bind<
  Omit<Native.FormProps, "submit"> & {
    readonly submit?: ReactNode;
  }
>("Form", ["submit"]);
export const FormField = bind<Native.FormFieldProps>("FormField");
export const Input = bind<Native.InputProps>("Input");
export const LoadingState = bind<Native.LoadingStateProps>("LoadingState");
export const Panel = bind<Native.PanelProps>("Panel");
export const Radio = bind<Native.RadioProps>("Radio");
export const Row = bind<Native.RowProps>("Row");
export const SecretInput = bind<Native.SecretInputProps>("SecretInput");
export const Sidebar = bind<Native.SidebarProps>("Sidebar");
export const Slider = bind<Native.SliderProps>("Slider");
export const Spacer = bind<Native.SpacerProps>("Spacer");
export const Spinner = bind<Native.SpinnerProps>("Spinner");
export const Stack = bind<Native.StackProps>("Stack");
export const StatusState = bind<Native.StatusStateProps>("StatusState");
export const Switch = bind<Native.SwitchProps>("Switch");
export const Text = bind<Native.TextProps>("Text");
export const ThemePreview = bind<Native.ThemePreviewProps>("ThemePreview");
