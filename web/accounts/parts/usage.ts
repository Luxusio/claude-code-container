import "./usage.css";
import { h, timeText, meter } from "../../ui";

export interface UsageWindow { label: string; remaining: number; reset?: number; models?: string }
export type UsageState = "ready" | "unsupported" | "login" | "waiting";
export interface Remaining {
    state: UsageState;
    windows: UsageWindow[];
    /** When its CLI said so. */
    checkedAt?: number;
}
/** Why there is no present number: in one line of a bar, and where there is room to say more. */
export const usageProblems: Record<Exclude<UsageState,"ready">,[short: string, long: string]> = {
    unsupported:["도구 화면에서 확인","이 도구는 사용량을 CCC에 알려 주지 않습니다. 도구 화면에서 확인하세요."],
    login:["로그인 필요","다시 로그인하면 사용량이 나타납니다."],
    waiting:["첫 답 뒤에 표시","사용량은 이 계정의 세션이 첫 답을 받은 뒤에 나타납니다."],
};

/** What is left of an account. Below `warning` percent it is marked. */
export function remainingUsage({state,windows,checkedAt}: Remaining, warning = 20) {
    const problem = state !== "ready" ? usageProblems[state][1] : windows.length ? "" : usageProblems.unsupported[0];
    const groups = new Map<string | undefined,UsageWindow[]>();
    for (const w of windows) {
        const list = groups.get(w.models) ?? [];
        list.push(w);
        groups.set(w.models,list);
    }
    const items: HTMLElement[] = [];
    for (const [models,list] of groups) {
        if (models) items.push(h("div",{class:"usage-group ui-quiet"},models));
        for (const {label,remaining,reset} of list) {
            items.push(h("div",{class:"usage-window" + (remaining < warning ? " low" : "")},
                h("span",{},label),meter(remaining,{label:(models ? models + " " : "") + label + " 잔여량"}),
                h("span",{},h("b",{},remaining + "% 남음"),h("span",{class:"ui-quiet"},reset ? timeText(reset) + " 초기화" : "초기화 시각 미제공"))));
        }
    }
    return h("div",{class:"usage-left"},...items,
        problem && h("span",{class:"ui-quiet"},problem),
        checkedAt !== undefined && h("span",{class:"ui-quiet"},timeText(checkedAt) + " 확인"));
}
