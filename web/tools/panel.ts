import type { Search, Source } from "../../src/tool/domain/index.js";
import type { PanelModule } from "../app/contract";
import { failure } from "../app/failure";
import { installs } from "../app/installs";
import { createReading } from "../app/reading";
import { toolName } from "../sessions/parts/state";
import { button, field, form, h, iconButton, input, row } from "../ui";
import { toolIcon } from "../ui/atoms/icon";

export const sources: Record<Source,string> = {chosen:"직접 고른 파일",path:"PATH",manager:"버전 관리 도구",official:"기본 설치 위치"};
/** What is wrong with a tool that CCC cannot start. */
export function problemOf({looked}: Pick<Search,"looked">) {
    const broken = looked.find(l => l.problem === "broken"), own = looked.find(l => l.source === "chosen");
    if (broken) return (own ? "직접 고른 파일이" : "찾았지만") + " 실행되지 않습니다 · " + broken.where + (broken.why ? " · " + broken.why : "");
    return own ? "직접 고른 파일이 없어졌습니다 · " + own.where : "이 컴퓨터에서 찾지 못했습니다.";
}

/** The AI tools of this computer: which program CCC starts, and what to do if it finds none. */
export const mount: PanelModule["mount"] = (root,app) => {
    const problem = h("div",{class:"ui-stack"}), list = h("div",{class:"ui-stack"});
    root.append(h("p",{class:"ui-quiet"},"이 컴퓨터에서 세션을 열 때 쓰는 프로그램입니다. Docker 세션은 컨테이너 안의 도구를 씁니다."),problem,list);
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
        return row({lead:toolIcon(tool),title:name + (found?.version ? " " + found.version : ""),data:{tool},tip:found?.path,stacked:true,
            ...(found ? {} : broken ? {tone:"bad" as const,state:"실행되지 않음"} : {}),
            detail:found ? sources[found.source] + " · " + found.path : problemOf(search),
            actions:[chosen && button("자동으로 찾기",() => change(tool,null).catch(app.failed),{kind:"quiet"}),
                !found && !chosen && Object.hasOwn(installs,tool) && button("설치",() => app.open("install",{tool})),
                iconButton("folder",name + " 파일 고르기",() => pick(search))]});
    }
    return reading.panel({});
};
