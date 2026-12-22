import { button } from "../atoms";
import { h, type Child } from "../element";

/** What a failure means for the user, and `info` for what is no failure. */
export type NoticeKind = "input" | "state" | "outside" | "unsure" | "defect" | "info";
export interface NoticeContent {
    kind: NoticeKind;
    title?: string;
    text: string;
    /** Number of the entry in the log. */
    incident?: string;
    /** Everything that helps to find the cause, to be copied. Without private values. */
    copy?: string;
}
export interface NoticeActions {
    /** Repeats the same thing. Offered only where that is safe: never when it may have taken effect. */
    again?(): unknown;
    /** Reads the present state, for a failure that may have taken effect. */
    check?(): unknown;
    next?: {label: string; run(): unknown};
    close?(): void;
}
async function copyText(text: string) {
    await navigator.clipboard.writeText(text);
}
export function notice(content: NoticeContent, {again,check,next,close}: NoticeActions = {}) {
    const {kind,title,text,incident,copy} = content;
    const copied = h("span",{class:"ui-quiet",attrs:{role:"status"}});
    const actions: Child[] = [
        next && button(next.label,() => next.run()),
        again && kind === "outside" && button("다시 시도",again),
        check && (kind === "unsure" || kind === "defect") && button("상태 확인",check),
        copy !== undefined && button("오류 정보 복사",() => copyText(copy).then(() => { copied.textContent = "복사했습니다."; },
            () => { copied.textContent = "복사하지 못했습니다."; }),{kind:"quiet"}),
        copy !== undefined && copied,
        close && button("닫기",close,{kind:"quiet"}),
    ];
    // Only what the user cannot have expected interrupts a screen reader.
    return h("div",{class:"ui-notice " + kind,attrs:{role:kind === "defect" ? "alert" : "status"}},
        title && h("strong",{},title,incident && h("code",{},incident)),
        h("p",{},text),
        actions.some(Boolean) && h("div",{class:"ui-actions"},...actions));
}
