import { button } from "../atoms/button";
import { h, type Child } from "../element";

/** What a failure means for the user, and `info` for what is no failure. */
export type NoticeKind = "input" | "state" | "outside" | "unsure" | "defect" | "info";
export interface NoticeContent {
    kind: NoticeKind;
    title?: string;
    text: string;
    /** What the program that failed has written. Its reason comes last, so that is what the user sees first. */
    output?: string;
    /** Number of the entry in the log. */
    incident?: string;
    /** Doing the same again cannot help. */
    useless?: true;
    /** This page is not of the version that runs. The notice offers to load it again if it gets no next step. */
    reload?: true;
    /** Everything that helps to find the cause, to be copied. Without private values. */
    copy?: string;
}
/** What the user can do about it. */
export interface NoticeStep { label: string; run(): unknown; data?: Record<string,string> }
export interface NoticeActions {
    /** Repeats the same thing. Offered only where that is safe: never when it may have taken effect. */
    again?(): unknown;
    /** Reads the present state, for a failure that may have taken effect. */
    check?(): unknown;
    /** Several only where the user has to decide between them. */
    next?: NoticeStep | NoticeStep[];
    close?(): void;
}
async function copyText(text: string) {
    await navigator.clipboard.writeText(text);
}
/** `strip`: along the edge of what it is about, such as a terminal or an editor, and as low as its text allows. */
export function notice(content: NoticeContent, {again,check,next,close}: NoticeActions = {}, {strip = false}: {strip?: boolean} = {}) {
    const {kind,title,text,output,incident,copy,useless,reload} = content;
    const copied = h("span",{class:"ui-quiet",attrs:{role:"status"}});
    const actions: Child[] = [
        ...[next ?? []].flat().map(({label,run,data}) => button(label,() => run(),{data})),
        reload && !next && button("페이지 새로고침",() => location.reload()),
        again && !useless && kind === "outside" && button("다시 시도",again),
        check && (kind === "unsure" || kind === "defect") && button("상태 확인",check),
        copy !== undefined && button("오류 정보 복사",() => copyText(copy).then(() => { copied.textContent = "복사했습니다."; },
            () => { copied.textContent = "복사하지 못했습니다."; }),{kind:"quiet"}),
        copy !== undefined && copied,
        close && button("닫기",close,{kind:"quiet"}),
    ];
    // Only what the user cannot have expected interrupts a screen reader.
    return h("div",{class:"ui-notice " + kind + (strip ? " strip" : ""),attrs:{role:kind === "defect" ? "alert" : "status"}},
        title && h("strong",{},title,incident && h("code",{},incident)),
        h("p",{},text),
        output && h("pre",{class:"ui-output",tabIndex:0},h("code",{},output)),
        actions.some(Boolean) && h("div",{class:"ui-actions"},...actions));
}
