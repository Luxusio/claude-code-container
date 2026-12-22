import { h } from "../element";

/** `good`: works or done. `wait`: needs the user or is not certain. `bad`: failed. `off`: ended or not in use.
 *  `new`: finished, and the user has not looked at it yet. */
export type Tone = "good" | "wait" | "bad" | "off" | "new";
export const badge = (text: string, tone: Tone = "off") => h("span",{class:"ui-badge " + tone},text);
/** Color alone says nothing to many people, so the state also has a name. Leave it out only if the word stands beside it. */
export const dot = (tone: Tone, name?: string) => h("i",{class:"ui-dot " + tone,
    ...(name ? {title:name,attrs:{role:"img","aria-label":name}} : {attrs:{"aria-hidden":"true"}})});
