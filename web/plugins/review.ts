import { button, checkbox, details, effects, h, notice, type Child, type Tone } from "../ui";
import { isPerProject, type Content, type FileChange, type Plugin, type Projects, type Waiting } from "./model";
import { kindText, permissionText } from "./words";

type Effect = {text: string; tone?: Tone};
const changeText = {added:"추가",changed:"변경",removed:"삭제"};

export const paths = (lines: string[]) => h("ul",{class:"plugin-files",tabIndex:0},...lines.map(line => h("li",{},line)));
/** Names that may stand for secret values, above everything that could hide them. */
export const doubtful = (names: string[]) => names.length > 0
    && notice({kind:"state",title:"비밀 값이 없는지 확인하세요",text:names.join("\n")});

/** What the user gets, in the order of what matters to them. */
function gains({skills,servers,views,provides,automations}: Content): string[] {
    const place = (at: Content["views"][number]["place"]) => at.map(p => p === "panel" ? "세션 옆" : "대시보드").join(", ");
    return [...(skills.length ? ["스킬: " + skills.join(", ")] : []),...(servers.length ? ["에이전트가 쓰는 도구 (" + servers.map(s => s.name).join(", ") + ")"] : []),
        ...views.map(v => "화면: " + v.title + " (" + place(v.place) + ")"),...provides.map(kindText),...(automations.length ? ["준비된 자동화: " + automations.join(", ")] : [])];
}
export const gainsText = (content: Content) => gains(content).join(" · ");

function changes(waiting: Waiting, base: Content | undefined, running: boolean): Effect[] {
    const {files,from,approved} = waiting, now = gains(waiting);
    // Added again while it is off, or after it failed to start.
    if (from === undefined && approved)
        return [{text:"전에 확인하고 켰던 버전입니다. 계속하면 다시 켭니다."},...now.map(text => ({text})),{text:"저장한 설정은 그대로 둡니다."}];
    if (from === undefined) {
        return [{text:"처음 켭니다. 지금까지는 파일만 복사했고 아무것도 실행하지 않았습니다."},
            ...(now.length ? now.map((text): Effect => ({text:"생김: " + text,tone:"good"})) : [{text:"이 버전이 제공하는 기능이 없습니다."}])];
    }
    const before = base ? gains(base) : [], list: Effect[] = [];
    if (!running) list.push({text:"지금 켜져 있지 않은 플러그인을 이 버전으로 켭니다.",tone:"wait"});
    const gained = now.filter(g => !before.includes(g)), lost = before.filter(g => !now.includes(g));
    list.push(...gained.map((text): Effect => ({text:"생김: " + text,tone:"good"})),...lost.map((text): Effect => ({text:"없어짐: " + text,tone:"wait"})));
    if (!gained.length && !lost.length) list.push({text:"제공하는 기능의 종류는 그대로입니다."});
    list.push(files ? {text:"플러그인의 파일 " + files.length + "개가 바뀝니다."} : {text:"저장된 사본이 손상되어 바뀐 파일을 비교하지 못했습니다.",tone:"wait"});
    list.push({text:"저장한 설정은 그대로 둡니다."});
    return list;
}
function abilities(waiting: Waiting, base: Content | undefined, pluginTitle?: (id: string) => string): Effect[] {
    const {permissions,provides,domains,servers,main,skills,added,from,automations,needs} = waiting, isUpdate = from !== undefined;
    const marked = (isNew: boolean, text: string): Effect => isUpdate && isNew ? {text:"새로 추가: " + text,tone:"wait"} : {text};
    const runs = (name: string) => base?.servers.find(s => s.name === name)?.runs;
    const runsCode = servers.length > 0 || main !== undefined;
    const list: Effect[] = [
        ...(main === undefined ? [] : [marked(added.main,"CCC의 동작을 바꿉니다: " + (provides.map(kindText).join(", ") || "등록하는 기능 없음"))]),
        ...(provides.some(kind => ["runtimes","environments"].includes(kind))
            ? [marked(added.provides.some(kind => ["runtimes","environments"].includes(kind)),"세션이 어디서 무엇으로 실행되는지 바꿉니다")] : []),
        ...servers.map(({name,runs:command}) => marked(runs(name) !== command,(/^https?:/.test(command) ? "연결하는 서버: " : "실행하는 명령: ") + command)),
        ...permissions.map(name => marked(added.permissions.includes(name),permissionText(name))),
        ...domains.map(domain => marked(added.domains.includes(domain),"화면이 연결하는 주소: " + domain)),
    ].sort((a: Effect, b: Effect) => Number(b.tone === "wait") - Number(a.tone === "wait"));
    list.push(...(base?.permissions.filter(name => !permissions.includes(name)) ?? []).map((name): Effect => ({text:"더는 하지 않음: " + permissionText(name)})));
    // True for every program. Without it the list above would look like a limit.
    list.push(runsCode ? {text:"이 컴퓨터의 파일을 읽고 바꾸거나 인터넷에 연결하는 등 내 계정으로 할 수 있는 모든 일. CCC가 막지 못하니 만든 사람을 믿을 때만 계속하세요.",tone:"wait"}
        : {text:"프로그램을 실행하지 않습니다." + (skills.length ? " 에이전트가 스킬의 지시를 읽고 따릅니다." : "")});
    if (automations.length) list.push({text:"설치만으로는 자동화가 시작되지 않습니다. 빈칸을 채워 만들고 직접 켜야 시작합니다."});
    if (needs.length) list.push({text:"자동화에 함께 필요한 플러그인: " + needs.map(n => pluginTitle?.(n.plugin) ?? n.plugin).join(", ")});
    if (skills.length || servers.length) list.push({text:"Claude와 Codex 세션에서 쓸 수 있습니다. Antigravity와 터미널 세션에는 들어가지 않습니다."});
    return list;
}
/** Where a plugin is offered. `onchange` gets the whole choice. */
export function projectChoice(projects: {id: string; name: string}[], value: Projects, busy: boolean, onchange: (next: Projects) => void): HTMLElement {
    const chosen = new Set(value === "all" ? [] : value);
    const each = (box: HTMLElement, name: string) => {
        const control = box.querySelector("input")!;
        control.name = name;
        // A disabled one would lose the focus.
        if (busy) control.setAttribute("aria-disabled","true");
        control.addEventListener("click",event => { if (control.getAttribute("aria-disabled") === "true") event.preventDefault(); });
        return box;
    };
    return h("div",{class:"plugin-projects"},each(checkbox("모든 프로젝트",{checked:value === "all",onchange:on => onchange(on ? "all" : [...chosen])}),"project/all"),
        ...(value === "all" ? [] : projects.map(({id,name}) => each(checkbox(name,{checked:chosen.has(id),onchange(on) {
            if (on) chosen.add(id); else chosen.delete(id);
            onchange([...chosen]);
        }}),"project/" + id))));
}
const fileLine = (first: boolean) => ({path,change}: FileChange) => first ? path : changeText[change] + " " + path;

/** Everything the user agrees to. */
export function review(plugin: Plugin, busy: boolean, {choice,projects,approve,decline,pluginTitle}: {
    /** Shown while it is on nowhere yet. */
    choice?: HTMLElement; projects: Projects; approve(): unknown; decline(): unknown; pluginTitle?(id: string): string;
}): Child {
    const {waiting,versions,active,state} = plugin;
    if (!waiting) return undefined;
    const {files,from,version,commit,revision} = waiting, first = from === undefined;
    const base = versions.find(v => v.revision === waiting.base), running = state === "running" ? versions.find(v => v.revision === active) : undefined;
    const heading = first ? "켜기 전에 확인하세요" : "업데이트가 있습니다";
    const none = "번호 없음", step = first ? version && "버전 " + version : from === version ? (version && "버전 " + version + ", ") + "내용만 바뀜" : "버전 " + (from || none) + " → " + (version || none);
    const more = [commit && h("p",{class:"ui-quiet"},"커밋 " + commit),h("p",{class:"ui-quiet"},"식별값 " + revision.slice(0,12)),
        files && paths(files.map(fileLine(first)))];
    const blocked = choice && isPerProject(waiting) && projects !== "all" && !projects.length ? "사용할 프로젝트를 고르세요." : "";
    return h("section",{class:"plugin-review",attrs:{"aria-label":plugin.name + " " + heading}},
        h("div",{class:"plugin-head"},h("h4",{},heading),h("span",{class:"ui-quiet"},step)),
        running && h("p",{},"확인할 때까지 지금 버전" + (running.version && "(" + running.version + ")") + "을 계속 사용합니다."),
        effects(changes(waiting,base,!!running),"바뀌는 점"),
        effects(abilities(waiting,base,pluginTitle),"이 플러그인이 할 수 있는 일"),
        choice && isPerProject(waiting) && h("div",{},h("h4",{},"사용할 프로젝트"),choice),
        doubtful(files?.filter(f => f.doubtful && f.change !== "removed").map(f => f.path) ?? []),
        details(files ? "개발자용 정보와 파일 " + files.length + "개" : "개발자용 정보",more),
        h("div",{class:"ui-actions"},button(first ? "확인하고 켜기" : "업데이트 적용",approve,{kind:"main",busy,blocked,data:{acts:"approve/" + revision}}),
            button(first ? "켜지 않기" : running ? "지금 버전 계속 사용" : "업데이트하지 않기",decline,
                {kind:"quiet",busy,data:{acts:"decline/" + revision}})));
}
