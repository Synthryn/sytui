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
import { useRenderContext } from "../src/react/index.ts";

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

// A facade app names its context type once; `nativeFrame` exists only on the native applied
// commit, so reading it from the hook result needs no cast. The default stays host-neutral.
const hostRenderContext = useRenderContext<FacadeRenderContext>();
const hostNativeFrame = hostRenderContext.measuredScrollFor?.("1")?.commit.nativeFrame;
type HostNeutralCommit = NonNullable<
  ReturnType<NonNullable<ReturnType<typeof useRenderContext>["measuredScrollFor"]>>
>["commit"];
expectTypeOf<HostNeutralCommit>().not.toHaveProperty("nativeFrame");
expectTypeOf<
  NonNullable<ReturnType<NonNullable<FacadeRenderContext["measuredScrollFor"]>>>["commit"]
>().toHaveProperty("nativeFrame");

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

void hostNativeFrame;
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
