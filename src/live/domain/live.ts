/** One screen of the agent that a person can watch and use. Title and address come from the app: untrusted text. */
export interface LiveScreen { id: string; kind: string; title: string; address: string; session: string }
/** Why there is nothing to look at. `ended`: the session does not run any more. `local`: it runs without a container. `older`: its container cannot show screens yet.
 *  `older-image`: neither would a new one, because the image of this computer is just as old.
 *  `shared`: its container uses the network of the host. There the browser of the agent is no screen, and no app has a window. */
export type NoScreens = "ended" | "local" | "older" | "older-image" | "shared";
/** What the page gets, in this order. A picture is base64 and covers one area of the screen. */
export type LiveItem = {number: number} & ({event: Record<string,unknown> & {type: string}} | {picture: Record<string,unknown> & {data: string}});

/** The screens that belong to a session: its own browsers, and what the whole container shares. */
export const screensOf = (screens: LiveScreen[], session: string) =>
    screens.filter(s => (!s.session || s.session === session) && s.address !== "about:blank").map(({session:_,...shown}) => shown);
