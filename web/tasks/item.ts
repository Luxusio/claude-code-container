import "./item.css";
import type { Entry, Piece } from "../../src/task/domain/index.js";
import { questions } from "../accounts/parts/question";
import type { Notice } from "../app/answers";
import { createIntents } from "../app/change";
import type { App, Panel } from "../app/contract";
import { runtimes, sessionState, type ShownSession } from "../app/labels";
import { createTexts } from "../app/drafts";
import { createReading } from "../app/reading";
import { mountNotices } from "../inbox/panel";
import { button, checkbox, details, h, iconButton, menu, restFocus, row, setButton, textarea, timeText } from "../ui";
import { unsendable } from "../ui/atoms/input";
import { dot } from "../ui/atoms/badge";
import { addIcons } from "../ui/atoms/icon";
import { atOnce } from "../ui/atoms/toggle";
import { pressing } from "../ui/organisms/late";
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
export function mountItem(root: HTMLElement, app: App, back: (replace?: boolean) => void, onRemoved?: (id: string) => void): Panel & {show(id: string | undefined): void;
    /** All tasks of these projects, as the list has them now. */
    listed(tasks: ReadonlySet<string>, projects: ReadonlySet<string>): void;
    /** To its heading. */
    focus(): void} {
    const reading = createReading(app), problem = h("div"), asks = h("div"), live = h("div",{class:"item-live",hidden:true}), title = h("h2"), meta = h("p",{class:"ui-quiet"}), needs = h("div",{class:"item-needs",hidden:true}), body = h("div",{class:"item-body"});
    const steps = h("section",{hidden:true}), ways = h("section"), log = h("section",{class:"item-log"}), options = iconButton("more","작업 메뉴"), pictures = new Map<string,string>();
    let id: string | undefined, life = new AbortController(), hasQuestion = false, disposed = false;
    let composingBase: string | undefined, pendingDraft = false;
    const ending = new AbortController(), question = questions(), sending = new Set<string>(), menuBusy = new Set<string>();
    const drawOptions = () => setButton(options,{busy:!!id && menuBusy.has(id)});
    const field = textarea({rows:1,label:"이 작업에 대해 말하기",placeholder:"이 작업에 대해 말하기",oninput:() => { if (composingBase === undefined) keep(); drawWrite(); }}), send = iconButton("up","보내기",() => { void say(); });
    send.classList.add("item-send");
    const writeNote = h("p",{class:"ui-quiet",hidden:true});
    const toList = button("작업 목록",() => back(),{kind:"quiet",icon:"back"}), write = h("div",{class:"item-write"},writeNote,h("div",{},field,send));
    root.replaceChildren(h("div",{class:"item"},h("div",{class:"item-main"},h("div",{class:"item-top"},toList,options),title,meta,problem,
        h("div",{class:"item-body"},needs,asks,live,body),write),h("aside",{class:"item-side"},steps,ways,log)));
    let isDue = false, told = "";
    const isPressed = pressing(root,() => { if (isDue) draw(found.value()); });

    /** The list of everything leaves out projects that were put away. Their tasks are still there. */
    async function rowOf(id: string, signal: AbortSignal, skip?: string) {
        const listed = async (of: {project?: string}) => app.request("taskList",of,signal);
        let error: unknown, unread: string[] = [];
        try {
            const answer = await listed({});
            const row = answer.tasks.find(t => t.id === id);
            if (row) return row;
            unread = answer.unread ?? [];
        } catch (e) { if (signal.aborted) throw e; error = e; }
        const {projects} = await app.request("projectList",{archived:true},signal);
        const archived = await Promise.allSettled(projects.filter(p => p.archived && p.id !== skip).map(async p => (await listed({project:p.id})).tasks.find(t => t.id === id)));
        const found = archived.map(r => r.status === "fulfilled" ? r.value : undefined).find(Boolean);
        if (found) return found;
        const failed = archived.find((r): r is PromiseRejectedResult => r.status === "rejected");
        if (error !== undefined) throw error;
        if (unread.length) {
            const probed = await Promise.allSettled(unread.filter(p => p !== skip).map(async p => (await listed({project:p})).tasks.find(t => t.id === id)));
            const recovered = probed.map(r => r.status === "fulfilled" ? r.value : undefined).find(Boolean);
            if (recovered) return recovered;
            const probeFail = probed.find((r): r is PromiseRejectedResult => r.status === "rejected");
            if (probeFail) throw probeFail.reason;
        }
        if (failed) throw failed.reason;
        return undefined;
    }
    const found = reading.reader<string,Known>({of:() => id,place:problem,events:["task.changed","session.*","agent.*","inbox.changed","git.*","board.changed"],every:30000,
        async read(id,signal) {
            const known = homes.get(id!);
            let project = known, task: Opened | undefined;
            if (project) ({task} = await app.request<{task?: Opened}>("taskRead",{project,id},signal));
            if (!task) {
                const row = await rowOf(id!,signal,known);
                if (!row) return {};
                project = row.project;
                ({task} = await app.request<{task?: Opened}>("taskRead",{project,id},signal));
            }
            if (!task) return {};
            const at = task.session, own = {project:project!,...(at ? {session:at} : {})};
            const [{projects},origin,sessions] = await Promise.all([app.request("projectList",{archived:true},signal),
                at ? app.request<Origin>("boardOf",own,signal) : {},at ? app.request<{sessions: Listed[]}>("sessionList",{project:project!},signal) : {sessions:[]}]);
            const session = sessions.sessions.find(s => s.id === at), checkout = session?.refs.cwdRef, home = projects.find(p => p.id === project);
            // Without Git, or without the folder, there is nothing to list.
            const status = checkout ? await app.request<{changes?: {path: string}[]}>("gitStatus",{project:project!,checkout},signal).catch(() => undefined) : undefined;
            return {task,origin,session,...(home && !home.loose ? {project:home.name} : {}),...(status?.changes ? {files:{project:project!,checkout:checkout!,paths:[...new Set(status.changes.map(c => c.path))]}} : {})};
        },
        draw});
    // Asking means a program in the container, so not with every event of a session.
    const screens = reading.reader<{project: string; session: string},{screens: {title: string; address: string}[]}>({of() {
        const {task:t,session} = currentKnown();
        return t?.session && session && sessionState(session).life === "running" ? {project:t.project,session:t.session} : undefined;
    },place:h("div"),events:["session.*"],every:30000,read:(of,signal) => app.request("liveList",of,signal),draw:drawLive});
    function drawLive() {
        if ((isDue ||= isPressed())) return;
        const now = screens.value(), first = now?.screens[0], {task:t,session} = currentKnown();
        around(() => {
            live.hidden = !first || !t?.session || !session;
            live.replaceChildren(...(first && t?.session && session ? [h("div",{},h("strong",{class:"ui-clip"},first.title ? "‘" + first.title + "’ 화면이 켜져 있습니다" : "앱 화면이 켜져 있습니다"),
                h("p",{class:"ui-quiet"},"AI가 쓰는 것과 같은 화면입니다" + (now.screens.length > 1 ? `. 그 밖에 ${now.screens.length - 1}개` : ""))),
                button("직접 눌러 보기",() => app.open("live",{project:t.project,session:t.session}),{kind:"main",data:{key:"live"}})] : []));
        });
    }
    const actions = taskActions(app,found,t => t.id === id);
    const isQuestion = (n: Pick<Notice,"kind" | "state" | "answerable">) => n.state === "open" && n.answerable && ["question","approval","conflict","limit"].includes(n.kind);
    const waiting = mountNotices(asks,app,{silent:true,lead:true,shows:n => !!n.session && n.session === currentKnown().task?.session,key:() => currentKnown().task?.session || undefined,
        names:n => n.kind === "question" && n.answerable ? {title:"답을 기다립니다",detail:""} : undefined,count(_number,_sessions,_visible,shown) { hasQuestion = !!shown?.some(isQuestion); drawNeeds(); },left:() => restFocus(title)});
    function runMenu(taskId: string, work: () => Promise<unknown>) {
        if (menuBusy.has(taskId) || disposed) return;
        menuBusy.add(taskId);
        drawOptions();
        void work().finally(() => {
            menuBusy.delete(taskId);
            if (!disposed) drawOptions();
        });
    }
    const keepRevision = (taskId: string, cur: TaskRow) => {
        if (cur.id !== taskId) return;
        const shown = found.value()?.task;
        if (cur.revision > (shown?.id === taskId ? shown.revision : 0)) recordSaved(taskId,cur.revision,cur);
    };
    const optionsMenu = menu(options,() => {
        const raw = found.value()?.task, t = raw && newerOf(raw,latest.get(raw.id));
        if (!t) return [];
        const done = t.state === "done", busyNote = menuBusy.has(t.id) ? "앞선 작업이 끝난 뒤 누를 수 있습니다." : "";
        return [done
            ? {label:"다시 열기",icon:"undo",blocked:busyNote,run:() => runMenu(t.id,() => queue(t.id,async () => {
                if (disposed) return;
                const cur = await freshTask(t);
                if (disposed) return;
                if (cur.state !== "done") {
                    keepRevision(t.id,cur);
                    if (id === t.id) draw(found.value());
                    return;
                }
                const saved = await actions.change(cur,{state:"todo"},"다시 열었습니다.");
                recordSaved(t.id,cur.revision,saved);
                if (!disposed && id === t.id) draw(found.value());
            }))}
            : {label:"완료로 표시",icon:"check",blocked:busyNote,run:() => runMenu(t.id,() => queue(t.id,async () => {
                if (disposed) return;
                const cur = await freshTask(t);
                if (disposed) return;
                if (cur.state === "done") {
                    keepRevision(t.id,cur);
                    if (id === t.id) draw(found.value());
                    return;
                }
                const saved = await actions.change(cur,{state:"done"},"완료로 표시했습니다.");
                recordSaved(t.id,cur.revision,saved);
                if (!disposed && id === t.id) draw(found.value());
            }))},
            {label:"수정",icon:"edit",blocked:busyNote,run:() => runMenu(t.id,() => actions.edit(t,{back:options,signal:question.next(),enqueue:(work,base) => queue(t.id,async () => {
                if (disposed) return;
                const cur = await freshTask(base);
                if (disposed) return;
                return work(cur);
            }),onSaved:(rev,saved) => {
                if (disposed) return;
                recordSaved(t.id,rev,saved);
                if (id === t.id) draw(found.value());
            }}))},
            {label:"삭제",icon:"close",danger:true,blocked:busyNote,run:() => runMenu(t.id,async () => {
                const removed = await actions.remove(t,{back:options,signal:question.next(),enqueue:work => queue(t.id,async () => {
                    if (disposed) return false as const;
                    const cur = await freshTask(t);
                    return disposed ? false as const : work(cur);
                })});
                if (removed) {
                    gone.add(t.id);
                    onRemoved?.(t.id);
                    if (removed === "shown" && id === t.id) back(true);
                }
            })}];
    });

    /** Draws a part anew and leaves the focus with its control, or with the heading if that is gone. */
    function around(part: () => void) {
        const at = document.activeElement, isInside = at instanceof HTMLElement && root.contains(at), key = isInside ? at.dataset.key : undefined;
        part();
        const now = document.activeElement;
        const lost = !now || now === document.body || (now === at && (!now.isConnected || !!now.closest("[hidden]") || !!(now as {disabled?: boolean}).disabled));
        if (id && isInside && lost) {
            const back = key && root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
            restFocus((back && !back.closest("[hidden]") && !(back as {disabled?: boolean}).disabled && back) || title);
        }
    }
    function mergedTask(raw: Opened | undefined): Opened | undefined {
        if (!raw) return undefined;
        const newer = latest.get(raw.id);
        return newer && newer.revision > raw.revision ? {...newer,log:raw.log,pieces:raw.pieces} : raw;
    }
    function currentKnown(now = found.value()) {
        const raw = now?.task, t = mergedTask(raw), sameSession = !!t && t.session === raw?.session;
        return {
            task:t,
            origin:sameSession ? now?.origin ?? {} : {},
            session:sameSession ? now?.session : undefined,
            files:sameSession ? now?.files : undefined,
            project:now?.project,
            sessionStale:!!t?.session && !sameSession,
        };
    }
    function drawNeeds() { if (!(isDue ||= isPressed())) around(makeNeeds); }
    function makeNeeds() {
        const t = mergedTask(found.value()?.task), why = t?.shown.why, covered = why === "question" && hasQuestion;
        needs.hidden = !why || covered;
        if (!t || !why || covered) return needs.replaceChildren();
        const open = t.session && button("세션 열기",() => app.select({project:t.project,session:t.session}),{kind:"main",data:{key:"open"}});
        needs.replaceChildren(dot("wait"),h("span",{},whyText[why] + (why === "blocked" && t.reason ? ": " + t.reason : ".")),...(open ? [open] : []));
    }
    function drawWrite() {
        const {task:t,session,sessionStale} = currentKnown(), life = session ? sessionState(session).life : undefined, runs = life === "running", unknown = sessionStale || life === "unknown";
        const reason = unknown ? "세션 상태를 확인할 수 없어 말할 수 없습니다." : "세션이 끝나서 말할 수 없습니다.";
        write.hidden = !t?.session;
        writeNote.hidden = !t?.session || runs;
        writeNote.textContent = runs ? "" : reason;
        field.placeholder = runs ? "이 작업에 대해 말하기" : reason;
        setButton(send,{busy:!!id && sending.has(id),blocked:!runs ? (unknown ? "세션 상태를 확인할 수 없습니다." : "세션이 끝났습니다.") : unsendable(field.value,8192,"할 말을 입력하세요.")});
    }
    const by = (e: Entry, t: TaskRow) => e.by.kind === "user" ? "사용자" : app.sessionName?.(t.project,e.by.session) ?? "에이전트";
    /** What was drawn for another task goes at once. Anything else waits for the end of a press. */
    function draw(now: Known | undefined) {
        isDue = !!now && isPressed();
        if (!isDue) around(() => drawAll(now));
    }
    function drawAll(now: Known | undefined) {
        const raw = now?.task;
        if (raw) {
            const newer = latest.get(raw.id);
            if (newer && raw.revision >= newer.revision) latest.delete(raw.id);
            const below = staleBelow.get(raw.id);
            if (below !== undefined && raw.revision > below) staleBelow.delete(raw.id);
        }
        const t = mergedTask(raw);
        options.hidden = !t;
        if (!t && optionsMenu.matches(":popover-open")) optionsMenu.hidePopover();
        drawOptions();
        if (t) { gone.delete(t.id); homes.set(t.id,t.project); } else if (now && id) gone.add(id);
        title.textContent = t?.title ?? (now ? "삭제된 작업입니다" : "");
        if (!now || !t) {
            for (const part of [meta,live,body,steps,ways,log]) part.replaceChildren();
            told = "";
            live.hidden = true;
            steps.hidden = true;
            waiting.setScope?.({});
            return makeNeeds(),drawWrite();
        }
        const {origin,session,files,project} = currentKnown(now), runtime = session && runtimes[session.refs.runtime], {link} = origin;
        meta.textContent = [link?.key,project ?? "프로젝트 없음",runtime,origin.auto ? "자동화로 시작" + (origin.rule ? ": " + origin.rule : "") : link ? "버튼으로 시작" : "",states[t.shown.state].label].filter(Boolean).join(" · ");
        const isFree = mayGive(t,!!session && sessionState(session).life !== "ended");
        // What did not change stays: the user may read in the middle of a table, or have chosen some of the text.
        const wanted = JSON.stringify([t.id,t.result,t.pieces,t.evidence,files?.paths,isFree,t.shown.state,t.session]);
        if (wanted !== told) drawBody(t,isFree,files?.paths);
        told = wanted;
        for (const [k,v] of savedTicks) if (k.startsWith(t.id + ":") && t.revision > v.above) savedTicks.delete(k);
        steps.hidden = !t.steps.length;
        const keyOf = (s: Opened["steps"][number]) => tickKey(t.id,s.id);
        const doneOf = (s: Opened["steps"][number]) => ticks.get(keyOf(s)) ?? savedTicks.get(keyOf(s))?.done ?? s.done;
        steps.replaceChildren(h("h3",{},"단계",h("span",{},t.steps.filter(doneOf).length + "/" + t.steps.length)),...t.steps.map(s => {
            const box = checkbox(s.title,{checked:doneOf(s)});
            atOnce(box.querySelector("input")!,done => tick(t,s.id,done),ticks.has(keyOf(s))).dataset.key = "step-" + s.id;
            return box;
        }));
        const at = t.session ? {project:t.project,session:t.session} : undefined;
        const links = [...(at ? [row({title:"세션",stacked:true,tone:session ? sessionState(session).tone : "off",detail:[runtime,session ? sessionState(session).label : "목록에 없음"].filter(Boolean).join(" · "),open:() => app.select(at),data:{key:"session"}})] : []),
            ...(files ? [row({title:"폴더 변경",stacked:true,tone:"off",detail:files.paths.length ? `파일 ${files.paths.length}개` : "변경 없음",open:() => app.open("git",{project:files.project,checkout:files.checkout,...(at ? {session:at.session} : {})}),data:{key:"git"}})] : []),
            ...(link ? [row({title:/\/(?:pull|merge_requests)\/\d+(?:[/?#]|$)/.test(link.url) || /!\d+$/.test(link.key) ? "변경 요청 페이지" : "이슈 페이지",stacked:true,tone:"off",detail:link.key,href:link.url,data:{key:"link"}})] : [])];
        ways.replaceChildren(...(links.length ? [h("h3",{},"바로 가기"),...links] : []));
        const opened = log.querySelector("details")?.open;
        const history = details("기록",[h("ul",{},...[...t.log].reverse().map(e => h("li",{class:"ui-quiet"},[timeText(e.at),by(e,t),entryText[e.what] + (e.text ? ": " + e.text : "")].join(" · "))))],opened);
        history.querySelector("summary")!.dataset.key = "log";
        log.replaceChildren(history);
        waiting.setScope?.({});
        makeNeeds();
        drawLive();
        drawWrite();
    }
    function drawBody(t: Opened, isFree: boolean, paths: string[] = []) {
        const pieces = drawPieces(app,t.project,t.pieces,pictures,life.signal), more = paths.length - mostFiles;
        body.replaceChildren(...(t.result ? [h("section",{},h("h3",{},"결과"),h("p",{},t.result))] : []),...(pieces.length ? [h("p",{class:"ui-quiet"},"에이전트가 정리한 내용"),...pieces] : []),
            ...(t.evidence?.length ? [h("section",{},h("h3",{},"확인한 방법"),...drawPieces(app,t.project,[{type:"checks",items:t.evidence.map(text => ({text,ok:true}))}],pictures,life.signal))] : []),
            ...(paths.length ? [h("section",{},h("h3",{},"이 폴더에서 바뀐 파일",h("span",{},String(paths.length))),h("p",{class:"ui-quiet"},"같은 폴더의 다른 세션이나 직접 바꾼 파일도 함께 보입니다."),h("ul",{class:"item-files"},...paths.slice(0,mostFiles).map(p => h("li",{class:"ui-clip",tip:p},p))),more > 0 && h("p",{class:"ui-quiet"},`그 밖에 ${more}개`))] : []),
            ...(isFree ? [h("section",{},h("p",{class:"ui-quiet"},t.shown.state === "attention" ? "맡기면 새 세션에서 이어서 합니다." : t.session ? "다시 할 일이 되었습니다. 맡기면 새 세션에서 시작합니다." : "아직 아무도 시작하지 않았습니다."),h("div",{class:"ui-actions"},button("맡기기",() => queue(t.id,async () => {
                if (disposed) return;
                const cur = await freshTask(t);
                if (disposed) return;
                if (cur.state === "done") {
                    keepRevision(t.id,cur);
                    if (id === t.id) draw(found.value());
                    return;
                }
                const saved = await actions.give(cur);
                recordSaved(t.id,cur.revision,saved);
                if (!disposed && id === t.id) draw(found.value());
            }),{kind:"main",data:{key:"give:" + t.id}})))]
                : !pieces.length && !t.result ? [h("p",{class:"ui-quiet"},!t.session
                    ? (t.shown.state === "done" ? "남긴 결과가 없습니다." : "아직 정리한 내용이 없습니다.")
                    : t.shown.state === "done"
                        ? "정리한 내용이 없습니다. 자세한 과정은 세션에서 볼 수 있습니다."
                        : "에이전트가 아직 정리한 내용이 없습니다. 자세한 과정은 세션에서 볼 수 있습니다.")] : []));
    }
    /** What was pressed and is not saved yet. One is saved after the other, each on top of what the one before left. */
    const ticks = new Map<string,boolean>(), turns = new Map<string,Promise<unknown>>(), latest = new Map<string,TaskRow>(), staleBelow = new Map<string,number>(), savedTicks = new Map<string,{done: boolean; above: number}>();
    const newerOf = (a?: TaskRow, b?: TaskRow) => a && b ? (b.revision > a.revision ? b : a) : a ?? b;
    const tickKey = (taskId: string, stepId: string) => taskId + ":" + stepId;
    function recordSaved(taskId: string, baseRevision: number, saved: TaskRow | boolean) {
        if (saved && typeof saved === "object") {
            latest.set(taskId,saved);
            for (const [k,v] of savedTicks) if (k.startsWith(taskId + ":") && saved.revision > v.above) savedTicks.delete(k);
        } else if (saved) {
            staleBelow.set(taskId,Math.max(staleBelow.get(taskId) ?? 0,baseRevision));
        }
    }
    async function freshTask(first: TaskRow): Promise<TaskRow> {
        const known = found.value()?.task, current = known?.id === first.id ? known : undefined;
        const cached = newerOf(first,newerOf(current,latest.get(first.id)));
        const needsRead = !cached || cached.revision <= (staleBelow.get(first.id) ?? 0);
        const fetched = needsRead ? await app.request<{task?: Opened}>("taskRead",{project:first.project,id:first.id},ending.signal).then(r => r.task,() => undefined) : undefined;
        return newerOf(cached,fetched) ?? first;
    }
    function queue<R>(taskId: string, work: () => Promise<R>): Promise<R> {
        const previous = turns.get(taskId) ?? Promise.resolve();
        const mine = previous.catch(() => undefined).then(work);
        turns.set(taskId,mine);
        const clean = () => { if (turns.get(taskId) === mine) turns.delete(taskId); };
        mine.then(clean,clean);
        return mine;
    }
    function tick(first: Opened, step: string, done: boolean) {
        const key = tickKey(first.id,step);
        ticks.set(key,done);
        return queue(first.id,async () => {
            if (disposed) return false;
            const t = await freshTask(first);
            if (disposed) { if (ticks.get(key) === done) ticks.delete(key); return false; }
            if (!t.steps.some(s => s.id === step)) {
                if (ticks.get(key) === done) ticks.delete(key);
                if (!disposed && id === first.id) draw(found.value());
                return false;
            }
            const saved = await actions.change(t,{steps:t.steps.map(({id,title,done:was}) => ({id,title,done:id === step ? done : was}))},"바꿨습니다.");
            recordSaved(first.id,t.revision,saved);
            if (saved === true) savedTicks.set(key,{done,above:t.revision});
            if (ticks.get(key) === done) ticks.delete(key);
            if (!disposed && id === first.id) draw(found.value());
            return saved !== false;
        });
    }
    const saying = createIntents("task");
    /** What was written about each task and not sent. */
    const drafts = createTexts("task",(_,to) => {
        if (to !== id) return;
        if (composingBase !== undefined) { pendingDraft = true; return; }
        const next = drafts.known(to) ?? "";
        if (field.value !== next) field.value = next;
        drawWrite();
    });
    /** Deleted tasks, whose text can go nowhere any more, and the project of each task that was shown. */
    const gone = new Set<string>(), homes = new Map<string,string>();
    const keep = () => { if (id) if (field.value.trim()) drafts.set(id,field.value); else drafts.forget(id); };
    function settleDraft() {
        if (composingBase === undefined) { keep(); return; }
        const base = composingBase;
        composingBase = undefined;
        const hadPending = pendingDraft;
        pendingDraft = false;
        if (!id) return;
        if (!hadPending) { keep(); return; }
        const typed = field.value, before = drafts.known(id) ?? "";
        const arrived = base.trim() && before.endsWith("\n\n" + base)
            ? before.slice(0,before.length - base.length - 2)
            : before === base ? "" : before;
        const next = arrived && typed.trim() ? arrived + "\n\n" + typed : typed.trim() ? typed : arrived;
        if (next.trim()) drafts.set(id,next); else drafts.forget(id);
        if (field.value !== next) field.value = next;
    }
    field.addEventListener("compositionstart",() => { composingBase = id ? drafts.known(id) ?? "" : ""; pendingDraft = false; });
    field.addEventListener("compositionend",() => { if (disposed || composingBase === undefined) return; settleDraft(); drawWrite(); });
    async function say() {
        const {task:t,session} = currentKnown(), text = field.value.trim();
        if (!t?.session || !session || sessionState(session).life !== "running" || !text || !id || sending.has(id)) return;
        const said = {project:t.project,session:t.session,text}, asked = id;
        sending.add(asked);
        drawWrite();
        try {
            const {told} = await app.change({about:"작업 ‘" + t.title + "’",of:{project:t.project},shown:() => id === asked,done:() => "전달했습니다.",run:send => saying(asked).run(said,requestId => send("messageSend",{...said,requestId}))});
            if (id === asked && field.value.trim() === text) field.value = "";
            drafts.forget(asked,d => d.trim() === text);
            if (!told) app.say("세션에 전달했습니다.");
        } catch (error) { app.failed(error); }
        finally { sending.delete(asked); if (!disposed) drawWrite(); }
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
    return {...panel,dirty:() => (composingBase !== undefined && !!field.value.trim() && !!id && !gone.has(id)) || drafts.written(task => !gone.has(task)) || !!waiting.dirty?.(),
        listed(tasks,projects) {
            for (const [task,project] of homes) if (tasks.has(task)) gone.delete(task); else if (projects.has(project)) gone.add(task);
        },
        show(next) {
            if (next === id) return;
            question.end();
            forget();
            life = new AbortController();
            if (composingBase !== undefined && document.activeElement === field) field.blur();
            settleDraft();
            id = next;
            drawOptions();
            field.value = (id && drafts.known(id)) ?? "";
            reading.moved();
            waiting.setScope?.({});
        },
        focus() { restFocus(title); },
        setVisible(next) { panel.setVisible(next); waiting.setVisible(next); question.setVisible(next); },
        dispose() { disposed = true; ending.abort(); question.dispose(); menuBusy.clear(); latest.clear(); staleBelow.clear(); savedTicks.clear(); settleDraft(); forget(); drafts.end(); panel.dispose(); waiting.dispose(); root.replaceChildren(); }};
}
