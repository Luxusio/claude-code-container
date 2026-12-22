import { h } from "../element";

/** Short, in the time of this computer. */
export const timeText = (at: number) => new Date(at).toLocaleString("ko-KR",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
export const time = (at: number) => h("time",{class:"ui-quiet",dateTime:new Date(at).toISOString(),title:new Date(at).toLocaleString("ko-KR")},timeText(at));
