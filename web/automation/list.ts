import { button, h, loading, row, timeText, type Tone } from "../ui";
import type { RuleSummary } from "./model";
import { placeName } from "./places";

export interface ListState {
    rules: RuleSummary[];
    /** The list was read at least once. */
    listed: boolean;
    projects: {id: string; name: string}[];
    /** What is open beside the list: a rule, something that has no entry here, or the runs of all rules. */
    opened: {rule?: string} | undefined;
}
export interface ListPorts { create(): void; importing(): void; everyRun(): void; open(rule: string): void }

export function ruleList({rules,listed,projects,opened}: ListState, {create,importing,everyRun,open}: ListPorts) {
    function ruleRow(r: RuleSummary) {
        const state = r.trouble ? "시작하지 못함" : r.enabled ? "켜짐" : "꺼짐";
        const tone: Tone = r.trouble ? "wait" : r.failed ? "bad" : r.enabled ? "good" : "off";
        const place = placeName(projects,r.project);
        const made = row({title:r.name,tone,state,stacked:true,selected:opened?.rule === r.id,open:() => open(r.id),
            detail:[state,place,r.open && `진행 ${r.open}`,r.failed && `실패 ${r.failed}`,r.changed && "적용 전 변경 있음",r.next && "다음 " + timeText(r.next)]
                .filter(Boolean).join(" · ")});
        made.classList.add("auto-rule");
        made.querySelector("button")!.dataset.key = "rule " + r.id;
        return made;
    }
    const start = button("새 자동화",create,{icon:"plus",kind:opened ? "plain" : "main"});
    const none = !listed ? loading()
        : !rules.length && h("p",{class:"ui-quiet auto-none"},"아직 자동화가 없습니다. 새로 만들거나, 다른 곳에서 복사한 자동화를 가져오세요.");
    return [h("div",{class:"auto-bar"},start,button("가져오기",importing,{kind:"quiet"})),
        row({title:"전체 기록",selected:!opened,open:everyRun}),...rules.map(ruleRow),...none ? [none] : []];
}
