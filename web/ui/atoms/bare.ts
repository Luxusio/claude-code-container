import { h, type Child } from "../element";

/** A button without a look of its own, for a line, a card or a picture that is pressed as a whole. The look belongs to the part that draws it.
 *  Everything that looks like a button is a `button` or an `iconButton`. */
export const bare = (props: Parameters<typeof h<"button">>[1], ...children: Child[]) => h("button",{type:"button",...props},...children);
