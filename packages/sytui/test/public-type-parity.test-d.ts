import { expectTypeOf, test } from "vitest";
import type {
  AppRenderContext as FacadeAppRenderContext,
  RenderContext as FacadeRenderContext,
  UIActionContext as FacadeActionContext,
  UIViewport as FacadeViewport,
} from "../src/public-types.ts";
import type {
  AppRenderContext as JsxAppRenderContext,
  RenderContext as JsxRenderContext,
  UIActionContext as JsxActionContext,
  UIViewport as JsxViewport,
} from "../src/jsx/index.ts";

declare const facadeViewport: FacadeViewport;
declare const jsxViewport: JsxViewport;
const viewportFromFacade: JsxViewport = facadeViewport;
const viewportFromJsx: FacadeViewport = jsxViewport;

declare const facadeRenderContext: FacadeRenderContext;
declare const jsxRenderContext: JsxRenderContext;
const renderContextFromFacade: JsxRenderContext = facadeRenderContext;
const renderContextFromJsx: FacadeRenderContext = jsxRenderContext;


declare const facadeAppRenderContext: FacadeAppRenderContext;
declare const jsxAppRenderContext: JsxAppRenderContext;
const appRenderContextFromFacade: JsxAppRenderContext = facadeAppRenderContext;
const appRenderContextFromJsx: FacadeAppRenderContext = jsxAppRenderContext;

type ActionContextWithoutLifecycle = Omit<FacadeActionContext, "signal">;
declare const facadeActionContext: ActionContextWithoutLifecycle;
declare const jsxActionContext: JsxActionContext;
const actionContextFromFacade: JsxActionContext = facadeActionContext;
const actionContextFromJsx: ActionContextWithoutLifecycle = jsxActionContext;

void viewportFromFacade;
void viewportFromJsx;
void renderContextFromFacade;
void renderContextFromJsx;
void appRenderContextFromFacade;
void appRenderContextFromJsx;
void actionContextFromFacade;
void actionContextFromJsx;

test("the facade and host-neutral contexts stay aligned", () => {
  expectTypeOf<true>().toEqualTypeOf<true>();
});
