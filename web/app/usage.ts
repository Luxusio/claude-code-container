import type { App } from "./contract";
import { button, h, setButton, timeText } from "../ui";
import { runtimes } from "./labels";

interface Window { label: string; remaining: number; reset?: number }
interface Quota { profile: string; windows: Window[]; state: "ready" | "unsupported" | "failed" | "login" | "limited" | "waiting" }
interface Answer { runtime: string; at: number; warningPercent: number; 
    /** Only the own account if it is known. Otherwise every account of the runtime. */
    accounts: Quota[]; account?: string }
const unread = new Map([["login","로그인을 확인하세요"],["failed","조회 실패"],["unsupported","사용량을 제공하지 않음"],["waiting","Claude가 첫 답을 한 뒤에 나타납니다."],["limited","조회가 잠시 제한됨"]]);

/** The short text of the bar, or nothing if it would not help the user. Numbers appear only for an account that is known to serve this session. */
export function usageSummary(usage: Answer) {
    const name = runtimes[usage.runtime] ?? usage.runtime;
    const own = usage.account === undefined ? undefined : usage.accounts[0];
    if (own) {
        const lowest = own.windows.reduce<Window | undefined>((low,w) => !low || w.remaining < low.remaining ? w : low,undefined);
        const problem = own.state === "login" || own.state === "limited" ? unread.get(own.state) : undefined;
        const said = lowest ? lowest.label + " " + lowest.remaining + "% 남음" : problem;
        return said && name + " · " + (usage.account ?? own.profile) + " · " + said;
    }
    return usage.accounts.some(a => a.windows.length) ? name + " · 계정별 잔여량" : undefined;
}

export function createUsage(app: App) {
    const details = h("div",{id:"quota",popover:"auto",ariaLabel:"계정별 잔여량"});
    const opener = button("",undefined,{icon:"usage",kind:"quiet"});
    opener.id = "usage";
    opener.hidden = true;
    opener.title = "잔여량 상세";
    opener.querySelector(".ui-label")!.classList.add("clip");
    opener.popoverTargetElement = details;
    let target = "", abort: AbortController | undefined, timer = 0, next: (() => void) | undefined;

    function draw(usage: Answer) {
        const text = usageSummary(usage);
        if (text) setButton(opener,{label:text});
        opener.hidden = !text;
        details.replaceChildren(h("h2",{},(runtimes[usage.runtime] ?? usage.runtime) + " 계정별 잔여량"),
            h("p",{class:"ui-quiet"},usage.account ? "이 세션은 " + usage.account + " 계정을 사용합니다." + (usage.accounts.length ? "" : " 이 계정의 잔여량은 지금 조회할 수 없습니다.")
                : "이 세션에 배정된 계정을 확인할 수 없습니다. 아래 수치를 이 세션의 잔여량으로 보지 마세요."),
            ...usage.accounts.map(a => h("section",{},h("h3",{},a.profile),
                ...(a.windows.length ? a.windows.map(w => h("div",{class:"window"},h("span",{},w.label),
                    h("meter",{min:0,max:100,value:w.remaining,class:w.remaining < usage.warningPercent ? "low" : ""}),h("b",{},w.remaining + "%"),
                    h("small",{},w.reset ? timeText(w.reset) + " 초기화" : "초기화 시각 미제공"))) : []),
                // Older numbers stay on the screen, so what became of the last lookup stands below them.
                ...(a.state !== "ready" || !a.windows.length ? [h("p",{class:"ui-quiet"},unread.get(a.state) || "잔여량 미제공")] : []))),
            usage.accounts.length || usage.account ? "" : h("p",{},"조회할 계정이 없습니다."),h("small",{class:"ui-quiet"},timeText(usage.at) + " 기준"));
    }
    async function read(project: string, session: string) {
        const key = target;
        abort = new AbortController();
        try {
            const usage = await app.request<Answer>("pageUsage",{project,session},abort.signal);
            if (key !== target) return; // the user moved on
            draw(usage);
        } catch {
            if (key !== target) return;
            // An earlier number would look like the present one.
            if (details.matches(":popover-open")) details.hidePopover();
            opener.hidden = true;
        }
        timer = window.setTimeout(() => { next = () => void read(project,session); if (!document.hidden) { const run = next; next = undefined; run(); } },60000);
    }
    document.addEventListener("visibilitychange",() => { if (!document.hidden && next) { const run = next; next = undefined; run(); } });
    return {nodes:[opener,details],show(project?: string, session?: string, runtime?: string) {
        const key = project && session && runtime && runtime !== "shell" ? project + "/" + session : "";
        if (key === target) return;
        target = key;
        abort?.abort();
        clearTimeout(timer);
        next = undefined;
        if (details.matches(":popover-open")) details.hidePopover();
        opener.hidden = true;
        if (key) void read(project!,session!);
    }};
}
export type Usage = ReturnType<typeof createUsage>;
