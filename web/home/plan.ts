import { RequestError, type PanelModule } from "../app/contract";
import { createReading } from "../app/reading";
import type { RuleSummary } from "../automation/model";
import { button } from "../ui/atoms/button";
import { timeText } from "../ui/atoms/time";
import { h } from "../ui/element";
import { row } from "../ui/molecules/layout";

const shown = 8;
/** Every rule that is on, without those behind the button of an issue list: what starts by the clock, the next one first, and then the others by name. */
export const activeRules = (rules: RuleSummary[]) => rules.filter(r => r.enabled && !r.needsIssue)
    .sort((a,b) => (a.next ?? Infinity) - (b.next ?? Infinity) || a.name.localeCompare(b.name));
/** What starts by an event needs what the event says, so it is not started here. */
export const startable = (r: RuleSummary) => r.enabled && (r.trigger === "manual" || r.trigger === "schedule");
export const startText = (r: RuleSummary) => r.next !== undefined ? timeText(r.next) : r.trigger === "manual" ? "직접 시작" : r.trigger === "schedule" ? "" : "이벤트로 시작";

export const mount: PanelModule["mount"] = (root, app) => {
    const problem = h("div"), list = h("div"), reading = createReading(app);
    /** Requests without a certain answer. Pressing again then asks for the same run, not for a second one. */
    const requests = new Map<string,string>();
    async function start(r: RuleSummary) {
        // The rule itself asks for the project.
        if (r.needsProject) return app.open("automation",{automation:r.id});
        if (!await app.confirm({title:"직접 시작",text:"‘" + r.name + "’ 자동화를 실제로 실행합니다.",action:"실행"})) return;
        const requestId = requests.get(r.id) ?? crypto.randomUUID();
        requests.set(r.id,requestId);
        try {
            await app.change({about:"자동화 ‘" + r.name + "’",done:() => "시작했습니다.",
                run:send => send("automationStart",{rule:r.id,requestId})});
            requests.delete(r.id);
        } catch (error) {
            const open = error instanceof RequestError && (error.kind === "unsure" || error.uncertain || error.code === "offline");
            if (!open) requests.delete(r.id);
            app.failed(error,{check:() => app.open("automation",{automation:r.id})});
        }
    }
    root.replaceChildren(h("header",{},h("h2",{},"자동화"),button("새 자동화",() => app.open("automation",{create:true}),{kind:"quiet",icon:"plus"}),
        button("모두 보기",() => app.open("automation",{}),{kind:"quiet"})),problem,list);
    reading.reader({of:() => "all",place:problem,events:["automation.run","automation.rules","project.*"],every:60000,
        async read(_all,signal) {
            const [{rules},{projects}] = await Promise.all([app.request<{rules: RuleSummary[]}>("automationList",{},signal),
                app.request<{projects: {id: string; name: string}[]}>("projectList",{archived:true},signal)]);
            return {rules:activeRules(rules),off:rules.filter(r => !r.enabled).length,names:projects.map(p => [p.id,p.name] as const)};
        },
        draw(now) {
            if (!now) return list.replaceChildren();
            const names = new Map(now.names), more = now.rules.length - shown;
            const rows = now.rules.slice(0,shown).map(r => row({title:r.name,stacked:true,tone:r.trouble ? "wait" : "off",
                detail:[startText(r),r.project && names.get(r.project),r.trouble && "시작하지 못함"].filter(Boolean).join(" · "),
                data:{rule:r.id},open:() => app.open("automation",{automation:r.id}),
                actions:startable(r) ? [button("실행",() => start(r),{kind:"quiet"})] : []}));
            const none = now.off ? `켜진 자동화가 없습니다. 꺼진 자동화 ${now.off}개는 모두 보기에 있습니다.` : "아직 자동화가 없습니다.";
            list.replaceChildren(...(rows.length ? rows : [h("p",{class:"ui-quiet"},none)]),
                ...(more > 0 ? [h("p",{class:"ui-quiet"},`그 밖에 ${more}개`)] : []));
        }});
    return reading.panel({dispose() { root.replaceChildren(); }});
};
