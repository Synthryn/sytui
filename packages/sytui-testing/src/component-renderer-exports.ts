import type {
  ComponentTestInput,
  ComponentTestRendererOptions,
} from "./component-renderer-types.ts";
import { ComponentTestRenderer } from "./component-renderer.ts";
import { ComponentTestRendererException } from "./component-renderer-errors.ts";
import { createUserEvent, userEvent } from "./component-renderer-user-event.ts";

export { ComponentTestRendererException, createUserEvent, userEvent };
export { getByRole, getByText, queryByRole, queryByText } from "./component-renderer-screen.ts";

export function renderComponent<State = unknown>(
  input: ComponentTestInput<State>,
  options: ComponentTestRendererOptions = {},
): ComponentTestRenderer<State> {
  return new ComponentTestRenderer<State>(input, options);
}

export const createComponentTestRenderer = renderComponent;
export const createTestRenderer = renderComponent;
export const renderTestComponent = renderComponent;
export const testRender = renderComponent;
export const render = renderComponent;
