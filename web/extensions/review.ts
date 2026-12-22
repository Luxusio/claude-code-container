import { button, details, effects, h, notice, type Child, type Tone } from "../ui";
import type { Extension, FileChange, Waiting } from "./model";
import { kindsText, permissionText } from "./words";

type Effect = {text: string; tone?: Tone};
const changeText = {added:"추가",changed:"변경",removed:"삭제"};

export const paths = (lines: string[]) => h("ul",{class:"ext-files"},...lines.map(line => h("li",{},line)));
/** Names that may stand for secret values, above everything that could hide them. */
export const doubtful = (names: string[]) => names.length > 0
    && notice({kind:"state",title:"비밀 값이 없는지 확인하세요",text:names.join("\n")});

function changes(waiting: Waiting, base: Extension["versions"][number] | undefined, running: boolean): Effect[] {
    const {files,from,capabilities,approved} = waiting, offered = kindsText(capabilities);
    // Added again while it is off, or after it failed to start.
    if (from === undefined && approved) {
        return [{text:"전에 확인하고 실행한 버전입니다. 계속하면 다시 실행합니다."},
            ...(offered ? [{text:"제공 기능: " + offered}] : []),
            {text:"저장한 설정은 그대로 둡니다."}];
    }
    if (from === undefined) {
        return [{text:"처음 실행합니다. 지금까지는 파일만 복사했고 아무것도 실행하지 않았습니다."},
            {text:offered ? "생기는 기능: " + offered : "CCC 화면에 보이는 기능은 없습니다.",...(offered ? {tone:"good" as const} : {})}];
    }
    const gained = kindsText(capabilities.filter(kind => !base?.capabilities.includes(kind)));
    const lost = kindsText(base?.capabilities.filter(kind => !capabilities.includes(kind)) ?? []);
    const list: Effect[] = [];
    if (!running) list.push({text:"지금 실행 중이 아닌 확장을 이 버전으로 켭니다.",tone:"wait"});
    if (gained) list.push({text:"새로 생기는 기능: " + gained,tone:"good"});
    if (lost) list.push({text:"없어지는 기능: " + lost,tone:"wait"});
    if (!gained && !lost) list.push({text:"기능의 종류는 그대로입니다."});
    list.push(files ? {text:"확장의 파일 " + files.length + "개가 바뀝니다."} : {text:"저장된 사본이 손상되어 바뀐 파일을 비교하지 못했습니다.",tone:"wait"});
    list.push({text:"저장한 설정은 그대로 둡니다."});
    return list;
}
function abilities({permissions,added,from}: Waiting, base: Extension["versions"][number] | undefined): Effect[] {
    const isNew = (name: string) => from !== undefined && added.includes(name);
    const asked = [...permissions].sort((a,b) => Number(isNew(b)) - Number(isNew(a)));
    const given = base?.permissions.filter(name => !permissions.includes(name)) ?? [];
    return [
        ...asked.map((name): Effect => isNew(name) ? {text:"새로 추가: " + permissionText(name),tone:"wait"} : {text:permissionText(name)}),
        ...given.map((name): Effect => ({text:"더는 하지 않음: " + permissionText(name)})),
        // True for every extension. Without it the list above would look like a limit.
        {text:"이 컴퓨터의 파일을 읽고 바꾸거나 인터넷에 연결하는 등 내 계정으로 할 수 있는 모든 일. CCC가 막지 못하니 만든 사람을 믿을 때만 계속하세요.",tone:"wait"},
    ];
}
const fileLine = (first: boolean) => ({path,change}: FileChange) => first ? path : changeText[change] + " " + path;

/** Everything the user agrees to. */
export function review(extension: Extension, busy: boolean, {approve,decline}: {approve(): unknown; decline(): unknown}): Child {
    const {waiting,versions,active,state} = extension;
    if (!waiting) return undefined;
    const {files,from,version,commit,revision} = waiting, first = from === undefined;
    const base = versions.find(v => v.revision === waiting.base), running = state === "running" ? versions.find(v => v.revision === active) : undefined;
    const heading = first ? "실행하기 전에 확인하세요" : "업데이트가 있습니다";
    const step = first ? "버전 " + version : from === version ? "버전 " + version + ", 내용만 바뀜" : "버전 " + from + " → " + version;
    const more = [commit && h("p",{class:"ui-quiet"},"커밋 " + commit),h("p",{class:"ui-quiet"},"식별값 " + revision.slice(0,12)),
        files && paths(files.map(fileLine(first)))];
    return h("section",{class:"ext-review",attrs:{"aria-label":extension.name + " " + heading}},
        h("div",{class:"ext-head"},h("h4",{},heading),h("span",{class:"ui-quiet"},step)),
        running && h("p",{},"확인할 때까지 지금 버전 " + running.version + "을 계속 사용합니다."),
        effects(changes(waiting,base,!!running),"바뀌는 점"),
        effects(abilities(waiting,base),"이 확장이 할 수 있는 일"),
        doubtful(files?.filter(f => f.doubtful && f.change !== "removed").map(f => f.path) ?? []),
        details(files ? "개발자용 정보와 파일 " + files.length + "개" : "개발자용 정보",more),
        h("div",{class:"ui-actions"},button(first ? "확인하고 실행" : "업데이트 적용",approve,{kind:"main",busy,data:{acts:"approve/" + revision}}),
            button(first ? "실행하지 않기" : running ? "지금 버전 계속 사용" : "업데이트하지 않기",decline,
                {kind:"quiet",busy,data:{acts:"decline/" + revision}})));
}
