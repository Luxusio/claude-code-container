import type { Search, Source } from "../../src/tool/domain/index.js";
import type { PanelModule } from "../app/contract";
import { register } from "../app/errors";
import { failure } from "../app/failure";
import { installs } from "../app/installs";
import { createReading } from "../app/reading";
import { toolName } from "../sessions/parts/state";
import { button, code, details, field, form, h, input, row } from "../ui";
import { toolIcon } from "../ui/atoms/icon";

register("toolChoose",{
    "tool-file-missing":"이 경로에 파일이 없습니다. 경로를 확인한 뒤 다시 입력하세요.",
    "tool-file-broken":({why}) => "이 파일은 실행되지 않습니다. 다른 파일을 고르거나 도구를 다시 설치하세요." + (typeof why === "string" ? "\n" + why : ""),
});
export const sources: Record<Source,string> = {chosen:"직접 고른 파일",path:"PATH",manager:"버전 관리 도구",official:"기본 설치 위치"};
/** One line for each place that CCC asked, in its order. */
export const lookedIn = ({looked}: Pick<Search,"looked">) => looked.map(({source,where,problem,why}) => sources[source] + (where && where !== sources[source] ? " (" + where + ")" : "") + ": "
    + (problem === "broken" ? "있지만 실행되지 않음" + (why ? " · " + why : "") : "없음"));

/** The AI tools of this computer: which program CCC starts, and what to do if it finds none. */
export const mount: PanelModule["mount"] = (root,app) => {
    const problem = h("div",{class:"ui-stack"}), list = h("div",{class:"ui-stack"});
    root.append(h("p",{class:"ui-quiet"},"이 컴퓨터에서 세션을 열 때 쓰는 프로그램입니다. 직접 고른 파일, PATH, mise, 기본 설치 위치 순서로 찾고, 실제로 실행되는 첫 번째 것을 씁니다. Docker 세션은 컨테이너 안의 도구를 씁니다."),problem,list);
    const reading = createReading(app), tools = reading.reader({of:() => "all",place:problem,waiting:"AI 도구를 찾는 중",events:["tools.changed"],
        read:(_all,signal) => app.request<{tools: Search[]}>("toolList",{},signal),draw(value) { list.replaceChildren(...(value?.tools ?? []).map(entry)); }});

    const change = (tool: string, file: string | null) => tools.during(() => app.request("toolChoose",{tool,file}));
    async function pick({tool,found,looked}: Search) {
        const own = looked.find(l => l.source === "chosen")?.where, path = input({label:"파일 경로",value:own ?? found?.path ?? ""});
        await form({title:toolName(tool) + " 파일 고르기",action:"이 파일 쓰기",wide:true,failed:error => failure(app,error),
            body:[h("p",{},"CCC가 이 파일을 한 번 실행해 확인한 뒤 저장합니다. 고른 뒤에는 이 파일만 씁니다."),field("파일 경로",path,{hint:"탐색기에서 파일을 오른쪽 클릭해 ‘경로로 복사’를 누르면 그대로 붙여 넣을 수 있습니다."}).root],
            submit:() => change(tool,path.value)});
    }
    function entry(search: Search) {
        const {tool,found,looked} = search, name = toolName(tool), chosen = found?.source === "chosen" || looked.some(l => l.source === "chosen"), broken = looked.some(l => l.problem === "broken");
        const line = row({lead:toolIcon(tool),title:name + (found?.version ? " " + found.version : ""),data:{tool},tip:found?.path,stacked:true,
            ...(found ? {} : broken ? {tone:"bad" as const,state:"실행되지 않음"} : {}),
            detail:found ? sources[found.source] + " · " + found.path : broken ? "찾았지만 실행되지 않습니다. 아래에서 이유를 확인하세요." : "이 컴퓨터에서 찾지 못했습니다.",
            actions:[chosen && button("자동으로 찾기",() => change(tool,null).catch(app.failed),{kind:"quiet"}),
                !found && !chosen && Object.hasOwn(installs,tool) && button("설치",() => app.open("install",{tool})),
                button("파일 고르기",() => pick(search),{kind:"quiet"})]});
        const seen = lookedIn(search);
        return h("div",{},line,!found && seen.length > 0 && details("찾아본 곳",[code(seen.join("\n"),"찾아본 곳")]));
    }
    return reading.panel({});
};
