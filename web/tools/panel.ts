import type { Search } from "../../src/tool/domain/index.js";
import { questions } from "../accounts/parts/question";
import type { PanelModule } from "../app/contract";
import { failure } from "../app/failure";
import { mac, windows } from "../app/keys";
import { installs } from "../app/installs";
import { createReading } from "../app/reading";
import { toolName } from "../sessions/parts/state";
import { button, field, form, h, iconButton, input, restFocus, row } from "../ui";
import { pressing } from "../ui/organisms/late";
import { toolIcon } from "../ui/atoms/icon";

/** What is wrong with a tool that CCC cannot start. */
export function problemOf({looked}: Pick<Search,"looked">) {
    const broken = looked.find(l => l.problem === "broken"), own = looked.find(l => l.source === "chosen");
    if (broken) return (own ? "직접 고른 파일이" : "찾았지만") + " 실행되지 않습니다 · " + broken.where + (broken.why ? " · " + broken.why : "");
    return own ? "직접 고른 파일이 없어졌습니다 · " + own.where : "이 컴퓨터에서 찾지 못했습니다.";
}

/** How to get the path of a program without typing it. */
const pathHint = windows ? "탐색기에서 파일을 오른쪽 클릭해 ‘경로로 복사’를 누르면 그대로 붙여 넣을 수 있습니다."
    : mac ? "Finder에서 Option 키를 누른 채 파일을 오른쪽 클릭하면 경로 이름을 복사할 수 있습니다." : "터미널에서 which 명령에 도구의 이름을 주면 경로가 나옵니다.";

/** The AI tools of this computer: which program CCC starts, and what to do if it finds none. */
export const mount: PanelModule["mount"] = (root,app) => {
    const question = questions();
    const problem = h("div",{class:"ui-stack"}), list = h("div",{class:"ui-stack"});
    let drawn = "";
    root.append(h("p",{class:"ui-quiet"},"이 컴퓨터에서 세션을 열 때 쓰는 프로그램입니다. Docker 세션은 컨테이너 안의 도구를 씁니다."),problem,list);
    const reading = createReading(app), tools = reading.reader({of:() => "all",place:problem,waiting:"AI 도구를 찾는 중",events:["tools.changed"],
        read:(_all,signal) => app.request<{tools: Search[]}>("toolList",{},signal),draw:() => draw()});
    // A list that comes while a button is held down would take the click away from it.
    const pressed = pressing(list,() => draw());
    function draw() {
        const all = tools.value()?.tools ?? [], now = JSON.stringify(all);
        if (pressed() || now === drawn) return;
        drawn = now;
        const held = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : undefined;
        list.replaceChildren(...all.map(entry));
        if (!held) return;
        // What was pressed can be gone with it. Its tool is still there.
        const {key,tool} = held.dataset, of = [...list.querySelectorAll<HTMLElement>("[data-tool]")].filter(e => e.dataset.tool === tool);
        const again = key === undefined ? undefined : of.find(e => e.dataset.key === key);
        if (again) again.focus({preventScroll:true}); else restFocus(of[0] ?? list);
    }

    const change = (tool: string, file: string | null) => tools.during(() => app.change({
        about:toolName(tool) + " 파일",
        done:() => file === null ? "자동으로 찾도록 바꿨습니다." : "저장했습니다.",
        run:send => send("toolChoose",{tool,file}),
    }));
    async function pick({tool,found,looked}: Search) {
        const own = looked.find(l => l.source === "chosen")?.where, path = input({label:"파일 경로",value:own ?? found?.path ?? ""});
        await form({signal:question.next(),title:toolName(tool) + " 파일 고르기",about:tool,action:"이 파일 쓰기",wide:true,failed:error => failure(app,error),
            body:[h("p",{},"CCC가 이 파일을 한 번 실행해 확인한 뒤 저장합니다. 고른 뒤에는 이 파일만 씁니다."),field("파일 경로",path,{hint:pathHint}).root],
            submit:() => change(tool,path.value)});
    }
    function entry(search: Search) {
        const {tool,found,looked} = search, name = toolName(tool), chosen = found?.source === "chosen" || looked.some(l => l.source === "chosen"), broken = looked.some(l => l.problem === "broken");
        return row({lead:toolIcon(tool),title:name + (found?.version ? " " + found.version : ""),data:{tool},tip:found?.path,stacked:true,
            ...(found ? {} : broken ? {tone:"bad" as const,state:"실행되지 않음"} : {}),
            detail:found ? (found.source === "chosen" ? "직접 고른 파일 · " : "") + found.path : problemOf(search),
            actions:[chosen && button("자동으로 찾기",() => change(tool,null).catch(app.failed),{kind:"quiet",data:{tool,key:"auto:" + tool}}),
                !found && !chosen && Object.hasOwn(installs,tool) && button("설치",() => app.open("install",{tool}),{data:{tool,key:"install:" + tool}}),
                iconButton("edit",name + " 파일 고르기",() => void pick(search),{data:{tool,key:"pick:" + tool}})]});
    }
    return reading.panel({setVisible:question.setVisible,dispose() { question.dispose(); root.replaceChildren(); }});
};
