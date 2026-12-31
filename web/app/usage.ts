import type { App } from "./contract";
import { button, h, setButton, timeText, setTip, meter } from "../ui";
import { restFocus } from "../ui/atoms/rest";
import { closePopoverSilently } from "../ui/molecules/float";
import { runtimes } from "./labels";

interface Window { label: string; remaining: number; reset?: number }
interface Quota { profile: string; windows: Window[]; state: "ready" | "unsupported" | "login" | "waiting" }
interface Answer { runtime: string; at: number; warningPercent: number; 
    /** The own account, if it is known. */
    accounts: Quota[]; account?: string }
const unread = new Map([["login","로그인을 확인하세요"],["unsupported","이 도구는 사용량을 CCC에 알려 주지 않습니다. 도구 화면에서 확인하세요."],["waiting","첫 답을 받은 뒤에 나타납니다."]]);

/** The short text of the bar, or nothing if it would not help the user. Numbers appear only for an account that is known to serve this session. */
export function usageSummary(usage: Answer) {
    const name = Object.hasOwn(runtimes,usage.runtime) ? runtimes[usage.runtime] : "플러그인";
    const own = usage.account === undefined ? undefined : usage.accounts[0];
    if (own) {
        const lowest = own.windows.reduce<Window | undefined>((low,w) => !low || w.remaining < low.remaining ? w : low,undefined);
        const problem = own.state === "login" ? unread.get(own.state) : undefined;
        const said = lowest ? lowest.label + " " + lowest.remaining + "% 남음" : problem;
        return said && name + " · " + (usage.account ?? own.profile) + " · " + said;
    }
    return undefined;
}

export function createUsage(app: App) {
    const details = h("div",{id:"quota",popover:"auto",ariaLabel:"계정별 잔여량"});
    const opener = button("",undefined,{icon:"usage",kind:"quiet"});
    opener.id = "usage";
    opener.hidden = true;
    setTip(opener,"잔여량 상세");
    opener.querySelector(".ui-label")!.classList.add("clip");
    opener.popoverTargetElement = details;
    let target = "", turn = 0, abort: AbortController | undefined, timer = 0, next: (() => void) | undefined;

    function hide() {
        const active = document.activeElement;
        const hadFocus = active === opener || (active !== null && details.contains(active));
        if (details.matches(":popover-open")) closePopoverSilently(details);
        opener.hidden = true;
        if (!hadFocus) return;
        const at = document.activeElement;
        if (at && at !== document.body && at !== opener && !details.contains(at)) return;
        const parent = opener.parentElement;
        const fallback = (parent && parent.checkVisibility?.() !== false ? parent : null)
            ?? document.querySelector<HTMLElement>(".content")
            ?? document.querySelector<HTMLElement>("main");
        if (fallback) restFocus(fallback);
    }
    function draw(usage: Answer) {
        const text = usageSummary(usage);
        if (text) { setButton(opener,{label:text}); opener.hidden = false; }
        else hide();
        details.replaceChildren(h("h2",{},(Object.hasOwn(runtimes,usage.runtime) ? runtimes[usage.runtime] : "플러그인") + " 계정별 잔여량"),
            h("p",{class:"ui-quiet"},usage.account ? "이 세션은 " + usage.account + " 계정을 사용합니다." + (usage.accounts.length ? "" : " 이 계정의 잔여량은 지금 조회할 수 없습니다.")
                : "이 세션이 어느 계정을 쓰는지 확인할 수 없습니다."),
            ...usage.accounts.map(a => h("section",{},h("h3",{},a.profile),
                ...(a.windows.length ? a.windows.map(w => h("div",{class:"window"},h("span",{},w.label),
                    meter(w.remaining,{low:w.remaining < usage.warningPercent,label:w.label + " 잔여량"}),h("b",{},w.remaining + "%"),
                    h("small",{},w.reset ? timeText(w.reset) + " 초기화" : "초기화 시각 미제공"))) : []),
                // Nothing was told yet, or never will be.
                ...(a.state !== "ready" || !a.windows.length ? [h("p",{class:"ui-quiet"},unread.get(a.state) || "잔여량 미제공")] : []))),
            h("small",{class:"ui-quiet"},timeText(usage.at) + " 기준"));
    }
    async function read(project: string, session: string, mine: number) {
        if (mine !== turn) return;
        const own = abort = new AbortController();
        try {
            const usage = await app.request<Answer>("pageUsage",{project,session},own.signal);
            if (mine !== turn) return; // the user moved on
            draw(usage);
        } catch {
            if (mine !== turn) return;
            // An earlier number would look like the present one.
            hide();
        }
        clearTimeout(timer);
        timer = window.setTimeout(() => {
            if (mine !== turn) return;
            next = () => void read(project,session,mine);
            if (!document.hidden) { const run = next; next = undefined; run(); }
        },60000);
    }
    document.addEventListener("visibilitychange",() => { if (!document.hidden && next) { const run = next; next = undefined; run(); } });
    return {nodes:[opener,details],show(project?: string, session?: string, runtime?: string) {
        const key = project && session && runtime && runtime !== "shell" ? project + "/" + session : "";
        if (key === target) return;
        target = key;
        const mine = ++turn;
        abort?.abort();
        clearTimeout(timer);
        next = undefined;
        hide();
        if (key) void read(project!,session!,mine);
    }};
}
export type Usage = ReturnType<typeof createUsage>;
