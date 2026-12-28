import { h } from "../element";

/** Signs that change the direction of the text behind them. Drawn as they are, code would read differently from what a program runs. */
const turns = /([\u202a-\u202e\u2066-\u2069])/;
/** Code with these signs written out. */
export const marked = (text: string) => text.split(turns).map((part,i) => i % 2
    ? h("span",{class:"ui-mark",tip:"글자 방향을 바꾸는 문자"},"U+" + part.charCodeAt(0).toString(16).toUpperCase()) : part);
