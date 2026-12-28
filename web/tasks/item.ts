import "./item.css";
import type { Entry, Piece } from "../../src/task/domain/index.js";
import { createIntent } from "../app/change";
import type { App, Panel } from "../app/contract";
import { runtimes, sessionState, type ShownSession } from "../app/labels";
import { createTexts } from "../app/drafts";
import { createReading } from "../app/reading";
import { mountNotices } from "../inbox/panel";
import { button, checkbox, details, h, iconButton, menu, row, setButton, textarea, timeText } from "../ui";
import { unsendable } from "../ui/atoms/input";
import { dot } from "../ui/atoms/badge";
import { addIcons } from "../ui/atoms/icon";
import { atOnce } from "../ui/atoms/toggle";
import { taskActions } from "./actions";
import { drawPieces } from "./pieces";
import { entryText, mayGive, states, whyText, type TaskRow } from "./words";

addIcons({back:["m15 5-7 7 7 7"]});
interface Opened extends TaskRow { log: Entry[]; pieces: Piece[] }
type Listed = Omit<ShownSession,"refs"> & {id: string; refs: {runtime: string; cwdRef?: string}};
interface Origin { link?: {key: string; url: string}; auto?: boolean; rule?: string }
interface Known { task?: Opened; origin?: Origin; session?: Listed; project?: string; files?: {project: string; checkout: string; paths: string[]} }
const mostFiles = 8;

/** One piece of work: what the agent wrote down about it, what it needs from the user and where it goes on. */
export function mountItem(root: HTMLElement, app: App, back: () => void): Panel & {show(id: string | undefined): void;
    /** All tasks of these projects, as the list has them now. */
    listed(tasks: ReadonlySet<string>, projects: ReadonlySet<string>): void;
    /** To its first button. */
    focus(): void} {
    const reading = createReading(app), problem = h("div"), asks = h("div"), live = h("div",{class:"item-live",hidden:true}), title = h("h2"), meta = h("p",{class:"ui-quiet"}), needs = h("div",{class:"item-needs",hidden:true}), body = h("div",{class:"item-body"});
    const steps = h("section",{hidden:true}), ways = h("section"), log = h("section",{class:"item-log"}), options = iconButton("more","작업 메뉴"), pictures = new Map<string,string>();
    let id: string | undefined, visible = false, life = new AbortController(), notices = 0, sending = false;
    const field = textarea({rows:1,label:"이 작업에 대해 말하기",placeholder:"이 작업에 대해 말하기",oninput:() => drawWrite()}), send = iconButton("up","보내기",() => say());
    send.classList.add("item-send");
    const toList = button("작업 목록",back,{kind:"quiet",icon:"back"}), write = h("div",{class:"item-write"},h("div",{},field,send));
    root.replaceChildren(h("div",{class:"item"},h("div",{class:"item-main"},h("div",{class:"item-top"},toList,options),title,meta,problem,
        h("div",{class:"item-body"},needs,asks,live,body),write),h("aside",{class:"item-side"},steps,ways,log)));

    /** The list of everything leaves out projects that were put away. Their tasks are still there. */
    async function rowOf(id: string, signal: AbortSignal) {
        const listed = async (of: {project?: string}) => (await app.request("taskList",of,signal)).tasks.find(t => t.id === id), row = await listed({});
        if (row) return row;
        const {projects} = await app.request("projectList",{archived:true},signal);
        return (await Promise.all(projects.filter(p => p.archived).map(p => listed({project:p.id})))).find(Boolean);
    }
    const found = reading.reader<string,Known>({of:() => id,place:problem,events:["task.changed","session.*","agent.*","inbox.changed","git.*","board.changed"],every:30000,
        async read(id,signal) {
            const row = await rowOf(id!,signal);
            if (!row) return {};
            const {project,session:at} = row, own = {project,...(at ? {session:at} : {})};
            const [{task},{projects},origin,sessions] = await Promise.all([app.request<{task?: Opened}>("taskRead",{project,id},signal),
                app.request("projectList",{archived:true},signal),
                at ? app.request<Origin>("boardOf",own,signal) : {},at ? app.request<{sessions: Listed[]}>("sessionList",{project},signal) : {sessions:[]}]);
            const session = sessions.sessions.find(s => s.id === at), checkout = session?.refs.cwdRef, home = projects.find(p => p.id === project);
            // Without Git, or without the folder, there is nothing to list.
            const status = checkout ? await app.request<{changes?: {path: string}[]}>("gitStatus",{project,checkout},signal).catch(() => undefined) : undefined;
            return {task,origin,session,...(home && !home.loose ? {project:home.name} : {}),...(status?.changes ? {files:{project,checkout:checkout!,paths:status.changes.map(c => c.path)}} : {})};
        },
        draw});
    // Asking means a program in the container, so not with every event of a session.
    const screens = reading.reader<{project: string; session: string},{screens: {title: string; address: string}[]}>({of() {
        const {task:t,session} = found.value() ?? {};
        return t?.session && session && sessionState(session).life === "running" ? {project:t.project,session:t.session} : undefined;
    },place:h("div"),events:["session.*"],every:30000,read:(of,signal) => app.request("liveList",of,signal),draw(now) {
        const first = now?.screens[0], t = found.value()?.task;
        live.hidden = !first || !t?.session;
        if (first && t?.session) live.replaceChildren(h("div",{},h("strong",{class:"ui-clip"},first.title ? "‘" + first.title + "’ 화면이 켜져 있습니다" : "앱 화면이 켜져 있습니다"),
            h("p",{class:"ui-quiet"},"AI가 쓰는 것과 같은 화면입니다" + (now.screens.length > 1 ? `. 그 밖에 ${now.screens.length - 1}개` : ""))),
            button("직접 눌러 보기",() => app.open("live",{project:t.project,session:t.session}),{kind:"main"}));
    }});
    const actions = taskActions(app,found,t => t.id === id);
    const waiting = mountNotices(asks,app,{silent:true,lead:true,shows:n => !!n.session && n.session === found.value()?.task?.session,key:() => found.value()?.task?.session ?? "",
        names:() => ({title:"답을 기다립니다",detail:""}),count(number) { notices = number; drawNeeds(); }});
    menu(options,() => {
        const t = found.value()?.task;
        if (!t) return [];
        const done = t.state === "done";
        return [done ? {label:"다시 열기",icon:"undo",run:() => void actions.change(t,{state:"todo"},"다시 열었습니다.")} : {label:"완료로 표시",icon:"check",run:() => void actions.change(t,{state:"done"},"완료로 표시했습니다.")},
            {label:"수정",icon:"edit",run:() => void actions.edit(t)},{label:"삭제",icon:"close",danger:true,async run() { if (await actions.remove(t)) { gone.add(t.id); back(); } }}];
    });

    function drawNeeds() {
        const {task:t} = found.value() ?? {}, why = t?.shown.why;
        needs.hidden = !why || notices > 0;
        if (!t || !why) return;
        const open = t.session && button("세션 열기",() => app.select({project:t.project,session:t.session}),{kind:"main"});
        needs.replaceChildren(dot("wait"),h("span",{},whyText[why] + (t.reason ? ": " + t.reason : ".")),...(open ? [open] : []));
    }
    function drawWrite() {
        const {task:t,session} = found.value() ?? {}, runs = !!session && sessionState(session).life === "running";
        write.hidden = !t?.session;
        field.disabled = !runs;
        field.placeholder = runs ? "이 작업에 대해 말하기" : "세션이 끝나서 말할 수 없습니다";
        setButton(send,{busy:sending,blocked:!runs ? "세션이 끝났습니다." : unsendable(field.value,8192,"할 말을 입력하세요.")});
    }
    const by = (e: Entry, t: TaskRow) => e.by.kind === "user" ? "사용자" : app.sessionName?.(t.project,e.by.session) ?? "에이전트";
    function draw(now: Known | undefined) {
        const t = now?.task, focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
        options.hidden = !t;
        if (t) { gone.delete(t.id); homes.set(t.id,t.project); } else if (now && id) gone.add(id);
        title.textContent = t?.title ?? (now ? "삭제된 작업입니다" : "");
        if (!now || !t) {
            for (const part of [meta,body,steps,ways,log]) part.replaceChildren();
            steps.hidden = true;
            return drawNeeds(),drawWrite();
        }
        const {origin = {},session,files,project} = now, runtime = session && runtimes[session.refs.runtime], {link} = origin;
        meta.textContent = [link?.key,project ?? "프로젝트 없음",runtime,origin.auto ? "자동화로 시작" + (origin.rule ? ": " + origin.rule : "") : link ? "버튼으로 시작" : "",states[t.shown.state].label].filter(Boolean).join(" · ");
        const told = drawPieces(app,t.project,t.pieces,pictures,life.signal), more = files && files.paths.length - mostFiles;
        body.replaceChildren(...(t.result ? [h("section",{},h("h3",{},"결과"),h("p",{},t.result))] : []),...(told.length ? [h("p",{class:"ui-quiet"},"에이전트가 정리한 내용"),...told] : []),
            ...(t.evidence?.length ? [h("section",{},h("h3",{},"확인한 방법"),...drawPieces(app,t.project,[{type:"checks",items:t.evidence.map(text => ({text,ok:true}))}],pictures,life.signal))] : []),
            ...(files?.paths.length ? [h("section",{},h("h3",{},"지금 바뀐 파일",h("span",{},String(files.paths.length))),h("ul",{class:"item-files"},...files.paths.slice(0,mostFiles).map(p => h("li",{class:"ui-clip",tip:p},p))),more! > 0 && h("p",{class:"ui-quiet"},`그 밖에 ${more}개`))] : []),
            ...(mayGive(t,!!session && sessionState(session).life !== "ended") ? [h("section",{},h("p",{class:"ui-quiet"},t.shown.state === "attention" ? "맡기면 새 세션에서 이어서 합니다." : t.session ? "다시 할 일이 되었습니다. 맡기면 새 세션에서 시작합니다." : "아직 아무도 시작하지 않았습니다."),h("div",{class:"ui-actions"},button("맡기기",() => actions.give(t),{kind:"main"})))]
                : !told.length && !t.result ? [h("p",{class:"ui-quiet"},"에이전트가 아직 정리한 내용이 없습니다. 자세한 과정은 세션에서 볼 수 있습니다.")] : []));
        steps.hidden = !t.steps.length;
        steps.replaceChildren(h("h3",{},"단계",h("span",{},t.steps.filter(s => s.done).length + "/" + t.steps.length)),...t.steps.map(s => {
            const box = checkbox(s.title,{checked:ticks.get(t.id + s.id) ?? s.done});
            atOnce(box.querySelector("input")!,done => tick(t,s.id,done)).dataset.key = "step-" + s.id;
            return box;
        }));
        const at = t.session ? {project:t.project,session:t.session} : undefined;
        const links = [...(at ? [row({title:"세션",stacked:true,tone:session ? sessionState(session).tone : "off",detail:[runtime,session ? sessionState(session).label : "목록에 없음"].filter(Boolean).join(" · "),open:() => app.select(at),data:{key:"session"}})] : []),
            ...(files ? [row({title:"변경",stacked:true,tone:"off",detail:files.paths.length ? `파일 ${files.paths.length}개` : "변경 없음",open:() => app.open("git",{project:files.project,checkout:files.checkout,...(at ? {session:at.session} : {})}),data:{key:"git"}})] : []),
            ...(link ? [row({title:/[!#]\d+$/.test(link.key) ? "변경 요청 페이지" : "이슈 페이지",stacked:true,tone:"off",detail:link.key,href:link.url,data:{key:"link"}})] : [])];
        ways.replaceChildren(...(links.length ? [h("h3",{},"바로 가기"),...links] : []));
        const opened = log.querySelector("details")?.open;
        log.replaceChildren(details("기록",[h("ul",{},...[...t.log].reverse().map(e => h("li",{class:"ui-quiet"},[timeText(e.at),by(e,t),entryText[e.what] + (e.text ? ": " + e.text : "")].join(" · "))))],opened));
        waiting.setScope?.({});
        drawNeeds();
        drawWrite();
        if (focused) root.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
    }
    /** What was pressed and is not saved yet. One is saved after the other, each on top of what the one before left. */
    const ticks = new Map<string,boolean>();
    let turn: Promise<unknown> = Promise.resolve();
    function tick(first: Opened, step: string, done: boolean) {
        const key = first.id + step;
        ticks.set(key,done);
        const mine = turn.then(async () => {
            const known = found.value()?.task, t = known?.id === first.id ? known : first;
            const saved = await actions.change(t,{steps:t.steps.map(({id,title,done:was}) => ({id,title,done:id === step ? done : was}))},"바꿨습니다.");
            if (ticks.get(key) === done) ticks.delete(key);
            // The list was drawn anew with the tick meanwhile, and may never have got it.
            draw(found.value());
            return saved;
        });
        turn = mine;
        return mine;
    }
    const saying = createIntent(undefined,"task");
    /** What was written about each task and not sent. */
    const drafts = createTexts("task",(_,to) => { if (to === id) { field.value = drafts.known(to) ?? ""; drawWrite(); } });
    /** Deleted tasks, whose text can go nowhere any more, and the project of each task that was shown. */
    const gone = new Set<string>(), homes = new Map<string,string>();
    const keep = () => { if (id) if (field.value.trim()) drafts.set(id,field.value); else drafts.forget(id); };
    async function say() {
        const t = found.value()?.task, text = field.value.trim();
        if (!t?.session || !text || sending) return;
        const said = {project:t.project,session:t.session,text}, asked = id;
        sending = true;
        drawWrite();
        try {
            const {told} = await app.change({about:"작업 ‘" + t.title + "’",of:{project:t.project},shown:() => id === asked,done:() => "전달했습니다.",run:send => saying.run(said,requestId => send("messageSend",{...said,requestId}))});
            if (id === asked && field.value.trim() === text) field.value = "";
            if (asked && drafts.known(asked)?.trim() === text) drafts.forget(asked);
            if (!told) app.say("세션에 전달했습니다.");
        } catch (error) { app.failed(error); }
        finally { sending = false; drawWrite(); }
    }
    field.addEventListener("keydown",event => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        send.click();
    });
    function forget() {
        life.abort();
        for (const url of pictures.values()) URL.revokeObjectURL(url);
        pictures.clear();
    }
    const panel = reading.panel({});
    return {...panel,dirty:() => !!field.value.trim() && !gone.has(id!) || drafts.written(task => !gone.has(task)) || !!waiting.dirty?.(),
        listed(tasks,projects) {
            for (const [task,project] of homes) if (tasks.has(task)) gone.delete(task); else if (projects.has(project)) gone.add(task);
        },
        show(next) {
            if (next === id) return;
            forget();
            life = new AbortController();
            keep();
            id = next;
            field.value = (id && drafts.known(id)) ?? "";
            ticks.clear();
            reading.moved();
            waiting.setScope?.({});
        },
        focus() { toList.focus({preventScroll:true}); },
        setVisible(next) { visible = next; panel.setVisible(next); waiting.setVisible(visible); },
        dispose() { forget(); drafts.end(); panel.dispose(); waiting.dispose(); root.replaceChildren(); }};
}
