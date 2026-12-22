import "./usage.css";
import { h, timeText } from "../../ui";

export interface UsageWindow { label: string; remaining: number; reset?: number }
export type UsageState = "ready" | "unsupported" | "failed" | "login" | "limited";
export interface Remaining {
    state: UsageState;
    windows: UsageWindow[];
    /** Of the last lookup, also of one that failed. */
    checkedAt?: number;
    /** Of the numbers. */
    measuredAt?: number;
}
/** Why there is no present number: in one line of a bar, and where there is room to say more. */
export const usageProblems: Record<Exclude<UsageState,"ready">,[short: string, long: string]> = {
    unsupported:["잔여량 미제공","이 로그인으로는 사용량을 조회할 수 없습니다."],
    failed:["조회 실패","사용량을 조회하지 못했습니다. 한도에 도달했다는 뜻은 아닙니다."],
    login:["로그인 필요","다시 로그인해야 사용량을 조회할 수 있습니다."],
    limited:["조회가 잠시 제한됨","사용량을 너무 자주 조회했습니다. 잠시 뒤 다시 확인하세요."],
};
/** The window that ends first decides how much is left. */
export const lowestWindow = (windows: UsageWindow[]) => 
    windows.reduce<UsageWindow | undefined>((low,w) => !low || w.remaining < low.remaining ? w : low,undefined);

/** What is left of an account. Below `warning` percent it is marked. */
export function remainingUsage({state,windows,checkedAt,measuredAt}: Remaining, warning = 20) {
    const old = state !== "ready" && windows.length > 0 && measuredAt !== undefined && " 위 수치는 " + timeText(measuredAt) + " 기준입니다.";
    const problem = state !== "ready" ? usageProblems[state][1] : windows.length ? "" : usageProblems.unsupported[0];
    return h("div",{class:"usage-left"},...windows.map(({label,remaining,reset}) => h("div",{class:"usage-window" + (remaining < warning ? " low" : "")},
        h("span",{},label),h("meter",{min:0,max:100,value:remaining,ariaLabel:label + " 잔여량"}),
        h("span",{},h("b",{},remaining + "% 남음"),h("span",{class:"ui-quiet"},reset ? timeText(reset) + " 초기화" : "초기화 시각 미제공")))),
        problem && h("span",{class:"ui-quiet"},problem + (old || "")),
        checkedAt !== undefined && h("span",{class:"ui-quiet"},timeText(checkedAt) + " 확인"));
}
