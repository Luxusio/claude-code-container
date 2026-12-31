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
    /** Trying again can work once a temporary blocker clears (for `state` codes like `busy`). */
    retryable?: true;
    /** Everything that helps to find the cause, to be copied. Without private values. */
    copy?: string;
}
/** What the user can do about it. */
export interface NoticeStep { label: string; run(): unknown; data?: Record<string,string>; busy?: boolean }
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
    const {kind,title,text,output,incident,copy,useless,retryable} = content;
    const copied = h("span",{class:"ui-quiet",attrs:{role:"status"}});
    let fallback: {box: HTMLElement; code: HTMLElement} | undefined;
    const actions: Child[] = [
        ...[next ?? []].flat().map(({label,run,data,busy}) => button(label,() => run(),{data,busy})),
        again && !useless && (kind === "outside" || retryable) && button("다시 시도",again),
        check && (kind === "unsure" || kind === "defect") && button("상태 확인",check),
        copy !== undefined && button("오류 정보 복사",() => copyText(copy).then(() => {
            copied.textContent = "복사했습니다.";
            fallback?.box.remove();
            fallback = undefined;
        },() => {
            copied.textContent = "복사하지 못했습니다. 골라 둔 오류 정보를 직접 복사하세요.";
            if (!fallback) {
                const code = h("code",{},copy);
                fallback = {box:h("pre",{class:"ui-output",tabIndex:0},code),code};
                bar?.before(fallback.box);
            }
            if (fallback.code.isConnected && fallback.code.checkVisibility?.({visibilityProperty:true}) !== false) globalThis.getSelection?.()?.selectAllChildren(fallback.code);
        }),{kind:"quiet"}),
        copy !== undefined && copied,
        close && button("닫기",close,{kind:"quiet"}),
    ];
    const bar = actions.some(Boolean) ? h("div",{class:"ui-actions"},...actions) : undefined;
    // Only what the user cannot have expected interrupts a screen reader.
    return h("div",{class:"ui-notice " + kind + (strip ? " strip" : ""),attrs:{role:kind === "defect" ? "alert" : "status"}},
        title && h("strong",{},title,incident && h("code",{},incident)),
        h("p",{},text),
        output && h("pre",{class:"ui-output",tabIndex:0},h("code",{},output)),
        bar);
}
