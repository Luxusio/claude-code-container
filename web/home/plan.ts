import { createIntents, startedText } from "../app/change";
import type { App, Panel } from "../app/contract";
import { createReading } from "../app/reading";
import { lasting } from "./lasting";
import type { Tell } from "./order";
import { homes as shared } from "./homes";
import type { RuleSummary } from "../automation/model";
import { button } from "../ui/atoms/button";
import { toggle } from "../ui/atoms/toggle";
import { timeText } from "../ui/atoms/time";
import { h } from "../ui/element";
import { row } from "../ui/molecules/layout";
import { runText, runTone } from "../automation/parts/run";

const shown = 8;
/** Every rule that can be on, without those behind the button of an issue list. First what is on: what starts by the clock, the next one first, and then the others by name. */
export const activeRules = (rules: RuleSummary[]) => rules.filter(r => (r.enabled || r.active !== undefined) && !r.needsIssue)
    .sort((a,b) => Number(b.enabled) - Number(a.enabled) || (a.next ?? Infinity) - (b.next ?? Infinity) || a.name.localeCompare(b.name));
/** What starts by an event needs what the event says, so it is not started here. */
export const startable = (r: RuleSummary) => r.enabled && (r.trigger === "manual" || r.trigger === "schedule");
export const startText = (r: RuleSummary) => r.next !== undefined ? "다음 " + timeText(r.next) : r.trigger === "manual" ? "직접 시작" : r.trigger === "schedule" ? "" : "이벤트로 시작";

/** How the latest run went, or that it goes on. */
export const lastText = ({last}: Pick<RuleSummary,"last">) => last && runText(last) + " " + timeText(last.at);

export function mount(root: HTMLElement, app: App, tell?: Tell): Panel {
    const homes = shared(), problem = h("div"), list = h("div"), heading = h("h2",{},"자동화"), reading = createReading(app), closed = new AbortController();
    let shownRows: Node[] = [], disposed = false;
    const drawn = lasting(list,heading,() => list.replaceChildren(...shownRows));
    const starts = createIntents();
    /** A row stays where it was first shown. Else the next click hits another rule after one was switched off. */
    const places = new Map<string,number>();
    async function start(r: RuleSummary) {
        if (disposed) return;
        // The rule itself asks for the project.
        if (r.needsProject) return app.open("automation",{automation:r.id});
        if (!await app.confirm({title:"지금 실행할까요?",text:"‘" + r.name + "’ 자동화를 실제로 실행합니다.",action:"실행",signal:closed.signal}) || disposed) return;
        const again = starts(r.id).open();
        try {
            await app.change({about:"자동화 ‘" + r.name + "’",done:() => startedText(again),
                run:send => starts(r.id).run("",requestId => send("automationStart",{rule:r.id,requestId}))});
        } catch (error) { if (!disposed) app.failed(error,{check:() => app.open("automation",{automation:r.id})}); }
    }
    function enabling(r: RuleSummary) {
        const made = toggle("",{checked:r.enabled,async onchange(on) {
            try {
                await app.change({about:"자동화 ‘" + r.name + "’",done:() => on ? "켰습니다." : "껐습니다.",run:send => found.during(() => send("automationEnable",{rule:r.id,enabled:on}))});
                // The row says by its color and its words what the user has just changed, without clobbering another switch still in flight.
                if (!disposed) drawn.late();
                return true;
            } catch (error) { if (!disposed) app.failed(error,{check:found.refresh}); return false; }
        }});
        const box = made.querySelector("input")!;
        box.ariaLabel = r.name + " 켜기";
        box.dataset.key = "enable:" + r.id;
        return made;
    }
    root.replaceChildren(h("header",{},heading,button("새 자동화",() => app.open("automation",{create:true}),{kind:"quiet",icon:"plus"}),
        button("모두 보기",() => app.open("automation",{list:true}),{kind:"quiet"})),problem,list);
    const found = reading.reader({of:() => homes.key(),place:problem,events:["automation.run","automation.rules","project.*"],every:60000,
        async read(_all,signal) {
            const [{rules},{projects}] = await Promise.all([app.request<{rules: RuleSummary[]}>("automationList",{},signal),
                app.request("projectList",{archived:true},signal)]);
            const drafts = rules.filter(r => !r.enabled && r.active === undefined && !r.needsIssue && homes.shows(r.project)).length;
            return {rules:activeRules(rules).filter(r => homes.shows(r.project)),drafts,names:projects.map(p => [p.id,p.name] as const)};
        },
        draw(now) {
            tell?.(now && {value:String(now.rules.filter(r => r.enabled).length),caption:"켜진 자동화"});
            shownRows = [];
            if (!now) { if (list.isConnected) drawn.late(); else drawn.now(); return; }
            for (const {id} of now.rules) if (!places.has(id)) places.set(id,places.size);
            const rules = [...now.rules].sort((a,b) => places.get(a.id)! - places.get(b.id)!);
            const names = new Map(now.names), more = now.rules.length - shown;
            const rows = rules.slice(0,shown).map(r => row({title:r.name,stacked:true,tone:r.trouble ? "wait" : r.last && ["bad","wait"].includes(runTone(r.last)) ? runTone(r.last) : r.enabled ? "good" : "off",
                detail:[lastText(r),startText(r),r.project && names.get(r.project),r.trouble && "시작하지 못함"].filter(Boolean).join(" · "),
                data:{rule:r.id,key:"rule:" + r.id},open:() => app.open("automation",{automation:r.id}),
                actions:r.trigger === "manual" ? [button("실행",() => start(r),{kind:"quiet",data:{key:"start:" + r.id},blocked:r.enabled ? "" : "꺼져 있는 자동화입니다."})] : [enabling(r)]}));
            const emptyText = now.drafts ? `적용하지 않은 자동화가 ${now.drafts}개 있습니다. 모두 보기에서 확인하고 적용하세요.` : "아직 자동화가 없습니다.";
            shownRows = [...(rows.length ? rows : [h("p",{class:"ui-quiet"},emptyText)]),
                ...(more > 0 ? [h("p",{class:"ui-quiet"},`그 밖에 ${more}개`)] : [])];
            drawn.late();
        }});
    return reading.panel({dispose() { disposed = true; closed.abort(); root.replaceChildren(); }});
}
