import type { PanelModule } from "../app/contract";
import { createReading } from "../app/reading";
import type { RuleSummary } from "../automation/model";
import { button, h, row, timeText } from "../ui";

const shown = 5;
/** Rules that start by the clock, the next one first. */
export const planned = (rules: RuleSummary[]) => rules.filter((r): r is RuleSummary & {next: number} => r.enabled && r.next !== undefined)
    .sort((a,b) => a.next - b.next);

export const mount: PanelModule["mount"] = (root, app) => {
    const problem = h("div"), list = h("div"), reading = createReading(app);
    root.replaceChildren(h("header",{},h("h2",{},"예정된 일"),button("모두 보기",() => app.open("automation",{}),{kind:"quiet"})),problem,list);
    reading.reader({of:() => "all",place:problem,events:["automation.run","automation.rules","project.*"],every:60000,
        async read(_all,signal) {
            const [{rules},{projects}] = await Promise.all([app.request<{rules: RuleSummary[]}>("automationList",{},signal),
                app.request<{projects: {id: string; name: string}[]}>("projectList",{archived:true},signal)]);
            return {rules:planned(rules),names:projects.map(p => [p.id,p.name] as const)};
        },
        draw(now) {
            if (!now) return list.replaceChildren();
            const names = new Map(now.names), more = now.rules.length - shown;
            const rows = now.rules.slice(0,shown).map(r => row({title:r.name,tone:r.trouble ? "wait" : "off",
                detail:[timeText(r.next),r.project && names.get(r.project),r.trouble && "시작하지 못함"].filter(Boolean).join(" · "),
                data:{rule:r.id},open:() => app.open("automation",{automation:r.id})}));
            list.replaceChildren(...(rows.length ? rows : [h("p",{class:"ui-quiet"},"예정된 자동화가 없습니다.")]),
                ...(more > 0 ? [h("p",{class:"ui-quiet"},`그 밖에 ${more}개`)] : []));
        }});
    return reading.panel({dispose() { root.replaceChildren(); }});
};
