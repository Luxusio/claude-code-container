import type { App } from "../app/contract";

/** As an address for an image. The page's own rules let it show nothing else than a blob; whoever shows it gives it free. */
export const borrowedPicture = (app: App, session: string, card: string, index: number) =>
    app.request<{data?: string}>("borrowPicture",{session,card,index}).then(({data}) => data && URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c => c.charCodeAt(0))],{type:"image/jpeg"})),() => undefined);
