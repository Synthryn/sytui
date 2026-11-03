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
} from "@sytui/jsx";
import type { SytuiAuthActionContext, SytuiAuthActionHandler } from "../src/adapters.ts";

declare const facadeViewport: FacadeViewport;
declare const jsxViewport: JsxViewport;
const viewportFromFacade: JsxViewport = facadeViewport;
const viewportFromJsx: FacadeViewport = jsxViewport;

declare const facadeRenderContext: FacadeRenderContext;
declare const jsxRenderContext: JsxRenderContext;
// The facade context narrows the host-neutral measured-scroll commit to the native one,
// so only its direction toward the host-neutral context holds; the rest is shared.
const renderContextFromFacade: JsxRenderContext = facadeRenderContext;
const renderContextFromJsx: Omit<FacadeRenderContext, "measuredScrollFor"> = jsxRenderContext;

declare const facadeAppRenderContext: FacadeAppRenderContext;
declare const jsxAppRenderContext: JsxAppRenderContext;
const appRenderContextFromFacade: JsxAppRenderContext = facadeAppRenderContext;
const appRenderContextFromJsx: Omit<FacadeAppRenderContext, "measuredScrollFor"> =
  jsxAppRenderContext;

type ActionContextWithoutLifecycle = Omit<FacadeActionContext, "signal">;
declare const facadeActionContext: ActionContextWithoutLifecycle;
declare const jsxActionContext: JsxActionContext;
const actionContextFromFacade: JsxActionContext = facadeActionContext;
const actionContextFromJsx: ActionContextWithoutLifecycle = jsxActionContext;

declare const authContext: SytuiAuthActionContext;
const authSignal: AbortSignal = authContext.signal;
const authHandler: SytuiAuthActionHandler = (_action, _snapshot, context) => {
  const signal: AbortSignal = context.signal;
  void signal;
  return { outcome: "completed" };
};
const migratedAuthHandler: SytuiAuthActionHandler = (_action, _snapshot) => ({
  outcome: "completed",
});

void viewportFromFacade;
void viewportFromJsx;
void renderContextFromFacade;
void renderContextFromJsx;
void appRenderContextFromFacade;
void appRenderContextFromJsx;
void actionContextFromFacade;
void actionContextFromJsx;
void authSignal;
void authHandler;
void migratedAuthHandler;
