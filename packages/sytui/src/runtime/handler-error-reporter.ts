/** Takes what an event handler threw, or rejected with, so the app keeps running. */
export type HandlerErrorReporter = (error: unknown) => void;
