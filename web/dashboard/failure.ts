import { RequestError, type App } from "../app/contract";

/** What the user wrote or chose does not fit, found out by the page itself. */
export const refuse = (app: App, text: string) => app.failed(new RequestError("invalid",text,undefined,{kind:"input",original:text}));
