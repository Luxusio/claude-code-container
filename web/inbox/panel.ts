import "./panel.css";
import type { Notice } from "../app/answers";
import { createIntents } from "../app/change";
import type { App, Panel, PanelModule, Send } from "../app/contract";
import { createTexts } from "../app/drafts";
import { nameOf, sessionState, type ShownSession } from "../app/labels";
import { hasAutomation } from "../app/offered";
import { createReading } from "../app/reading";
import { unnoticedWaiting, waits, type TreeSession } from "../app/tree";
// The first view shows this panel, so it takes the parts one by one. The list of all parts brings all of them.
import { dot } from "../ui/atoms/badge";
import { button, setButton } from "../ui/atoms/button";
import { textarea, unsendable } from "../ui/atoms/input";
import { select, setOptions } from "../ui/molecules/select";
import { h, type Child } from "../ui/element";
import { lateDrawing } from "../ui/organisms/late";
import { empty } from "../ui/molecules/empty";
import { kindText, noticeHead, noticeKinds, noticeProgress, noticeTone, type NoticeKind, type NoticeState } from "./parts/notice";

const everyProject = {value:"",label:"모든 프로젝트"}, missing = "답변을 먼저 입력하세요.";

/** A part of another page that has its own heading: only what waits for the user. */
export interface Brief {
    /** It hears how many there are, and which sessions they are of. `visible`: how many match `filter` (equals `number` when no `filter` is set). `shown`: loaded visible attention notices (`undefined` while unread/loading). */
    count(number: number, sessions: string[], visible?: number, shown?: readonly Notice[]): void;
    /** Whether this place shows the notice. `key` changes with what it answers. */
    shows(notice: Pick<Notice,"feature" | "project" | "session">): boolean;
    /** Optional client-side display filter (e.g. search) applied without refetching or altering the unfiltered count. */
    filter?(notice: Pick<Notice,"feature" | "project" | "session">): boolean;
    key(): string | undefined;
    /** What the notice is about, for a place that knows it better than the session does. */
    names?(notice: Notice): {title: string; detail: string; open?(): void} | undefined;
    /** The first answer of the first notice is the main button of the page. */
    lead?: boolean;
    /** Also the sessions that ask something in their own conversation. The place asks `shows` about them as `session`. */
    sessions?: boolean;
    /** The keyboard was in the last card, and the place hides what is left of this. */
    left?(): void;
    /** Says nothing without a notice. */
    silent?: boolean;
}
type Asking = ShownSession & TreeSession & {project: string; projectName?: string};
export function mountNotices(root: HTMLElement, app: App, brief?: Brief): Panel & {redraw(): void} {
    let notices: Notice[] = [], asking: Asking[] = [], projects = new Map<string,string>();
    /** Written but not sent. Kept while the list is redrawn. */
    const composing = new WeakMap<HTMLTextAreaElement,string>(), pendingDrafts = new Set<string>();
    const drafts = createTexts("inbox",(_,id) => syncDraft(id)), answers = createIntents("inbox"), sending = new Set<string>(), expanded = new Set<string>(), results = new Map<string,string>(), ending = new AbortController();
    const written = (n: Notice) => drafts.known(n.id) !== undefined;
    const confirmable = (n: Notice) => !n.read && !n.answerable && n.state !== "unconfirmed";
    const cards = new Map<string,{key: string; element: HTMLElement; area?: HTMLTextAreaElement; send?: HTMLButtonElement}>();
    let touched = false, disposed = false;
    function syncDraft(id: string) {
        const shown = cards.get(id);
        if (shown?.area && shown.area.isConnected && !shown.area.closest("[hidden]")) {
            if (composing.has(shown.area)) { pendingDrafts.add(id); return; }
            const next = drafts.known(id) ?? "";
            if (shown.area.value !== next) shown.area.value = next;
            if (shown.send) setButton(shown.send,{blocked:unsendable(next,8192,missing)});
            return;
        }
        cards.delete(id);
        if (list.isConnected) drawLater(); else drawNow();
    }
    const show = select([{value:"attention",label:"확인 필요"},{value:"all",label:"전체"},...Object.entries(noticeKinds).map(([value,label]) => ({value,label}))],
        {value:"attention",label:"표시할 알림",onchange() { touched = true; drawNow(); }});
    const project = select([everyProject],{label:"프로젝트",onchange:() => drawNow()});
    const count = h("span",{class:"ui-quiet",attrs:{role:"status"}}), problem = h("div"), list = h("div",{class:"inbox-list",tabIndex:-1});
    list.addEventListener("compositionstart",event => {
        if (!(event.target instanceof HTMLTextAreaElement)) return;
        const id = event.target.closest<HTMLElement>("[data-id]")?.dataset.id;
        composing.set(event.target,id ? drafts.known(id) ?? "" : "");
    });
    list.addEventListener("compositionend",event => {
        if (!(event.target instanceof HTMLTextAreaElement)) return;
        const base = composing.get(event.target) ?? "";
        composing.delete(event.target);
        const id = event.target.closest<HTMLElement>("[data-id]")?.dataset.id;
        if (!id) return;
        const typed = event.target.value;
        if (pendingDrafts.delete(id)) {
            const before = drafts.known(id) ?? "";
            const arrived = base.trim() && before.endsWith("\n\n" + base)
                ? before.slice(0,before.length - base.length - 2)
                : before === base ? "" : before;
            const next = arrived && typed.trim() ? arrived + "\n\n" + typed : typed.trim() ? typed : arrived;
            if (next.trim()) drafts.set(id,next); else drafts.forget(id);
            syncDraft(id);
        } else {
            if (typed.trim()) drafts.set(id,typed); else drafts.forget(id);
            const sendBtn = cards.get(id)?.send;
            if (sendBtn) setButton(sendBtn,{blocked:unsendable(typed,8192,missing)});
        }
    });
    const all = button("모두 확인",() => act("","모두 확인",async send => {
        const ids = shown().filter(confirmable).map(n => n.id);
        for (let i = 0; i < ids.length; i += 1000) await send("inboxRead",{ids:ids.slice(i,i + 1000)});
    }));
    all.hidden = true;
    root.replaceChildren(brief ? h("div",{class:"inbox-brief"},problem,list) : h("div",{class:"inbox"},h("div",{class:"inbox-bar"},show,project,count,all),problem,list));
    const reading = createReading(app), found = reading.reader({of:() => brief ? brief.key() : "all",place:problem,events:["inbox.changed",...(brief?.sessions ? ["session.*","agent.*"] : [])],...(brief?.sessions ? {every:15000} : {}),
        async read(_all,signal) {
            const [{notices},{projects},{rows}] = await Promise.all([app.request("inboxList",{},signal),
                app.request("projectList",{archived:true},signal),
                // What runs is told by its own part of the page, with the reason if it cannot be read.
                brief?.sessions ? app.request<{rows: Asking[]}>("dashboardQuery",{query:"running"},signal).catch(() => ({rows:[]})) : {rows:[]}]);
            return {notices,projects,asking:rows.filter(waits)};
        },
        draw(now) {
            if (!now) {
                notices = [];
                asking = [];
                cards.clear();
                pendingDrafts.clear();
                results.clear();
                list.replaceChildren();
                all.hidden = true;
                brief?.count(0,[],0);
                return;
            }
            notices = now.notices;
            asking = now.asking;
            drafts.keep(id => notices.some(n => n.id === id && n.answerable));
            for (const id of expanded) if (!notices.some(n => n.id === id && n.answerable)) expanded.delete(id);
            for (const id of results.keys()) if (!notices.some(n => n.id === id)) results.delete(id);
            if (now.projects.length !== projects.size || now.projects.some(p => projects.get(p.id) !== p.name)) {
                projects = new Map(now.projects.map(p => [p.id,p.name]));
                setOptions(project,[everyProject,...now.projects.map(p => ({value:p.id,label:p.name}))]);
            }
            if (list.isConnected) drawLater(); else drawNow();
        }});

    function shown() {
        const wanted = (n: Notice) => show.value === "all" || (show.value === "attention" ? n.attention || written(n) : n.kind === show.value);
        return notices.filter(n => (!brief || brief.shows(n)) && (!project.value || n.project === project.value) && wanted(n));
    }
    async function act(id: string, title: string, run: (send: Send) => Promise<unknown>) {
        if (sending.has(id)) return false;
        sending.add(id);
        drawNow();
        try {
            await app.change({about:"알림 ‘" + title + "’",done:() => "처리했습니다.",
                run:send => found.during(() => run(send))});
            return true;
        } catch (error) {
            if (!disposed) app.failed(error,{about:"‘" + title + "’:",check:found.refresh});
            return false;
        } finally {
            sending.delete(id);
            if (!disposed) drawNow();
        }
    }
    async function answer(n: Notice, choice?: string) {
        const text = drafts.known(n.id)?.trim() || undefined;
        const params = {id:n.id,revision:n.revision,...(choice === undefined ? {} : {choice}),...(text && n.reply ? {text} : {})};
        if (!await act(n.id,n.title,send => answers(n.id).run(params,requestId => send("inboxAnswer",{...params,requestId})))) return;
        const prevDraft = drafts.known(n.id);
        pendingDrafts.delete(n.id);
        drafts.forget(n.id,d => (d.trim() || undefined) === text);
        const wasExpanded = expanded.delete(n.id);
        if (drafts.known(n.id) !== prevDraft || (wasExpanded && !written(n))) {
            cards.delete(n.id);
            if (!disposed) drawNow();
        }
    }
    async function again(n: Notice) {
        const sure = await app.confirm({title:"답변을 다시 보낼까요?",text:"이미 전달됐다면 같은 답변을 두 번 받게 됩니다.",action:"다시 보내기",signal:ending.signal});
        if (sure && !disposed) await act(n.id,n.title,send => send("inboxRedeliver",{id:n.id}));
    }
    async function dismiss(n: Notice) {
        if (!await act(n.id,n.title,send => send("inboxDismiss",{id:n.id}))) return;
        const prevDraft = drafts.known(n.id);
        pendingDrafts.delete(n.id);
        drafts.forget(n.id);
        const wasExpanded = expanded.delete(n.id);
        if (drafts.known(n.id) !== prevDraft || wasExpanded) {
            cards.delete(n.id);
            if (!disposed) drawNow();
        }
    }
    async function showResult(n: Notice) {
        try {
            const text = (await app.request<{result: string}>("inboxResult",{id:n.id},ending.signal)).result || "남긴 내용이 없습니다.";
            if (disposed || !notices.some(x => x.id === n.id)) return;
            results.set(n.id,text);
            drawNow();
        } catch (error) {
            if (!disposed) app.failed(error);
        }
    }
    /** The actions that answer the notice come first, then the ways to the place it is about. */
    function actions(n: Notice, send: Child, brief = false): Child[] {
        const busy = sending.has(n.id), open = n.state === "open";
        return [
            ...(n.answerable ? n.choices ?? [] : []).map(c => button(c.label,() => answer(n,c.id),{busy,data:{key:n.id + ":choice:" + c.id}})),
            n.answerable && send,
            n.state === "unconfirmed" && button("다시 보내기",() => again(n),{busy,data:{key:n.id + ":again"}}),
            n.project && n.session && button("세션 열기",() => app.select({project:n.project,session:n.session}),{kind:brief ? "quiet" : "plain",data:{key:n.id + ":session"}}),
            n.checkout && open && button("변경 열기",() => app.open("git",{project:n.project,checkout:n.checkout}),{data:{key:n.id + ":git"}}),
            n.feature === "integration" && open && hasAutomation() && button("연동 설정 열기",() => app.open("integrations"),{data:{key:n.id + ":integrations"}}),
            n.feature === "automation" && hasAutomation() && button(n.about?.run ? "실행 보기" : "자동화 열기",() => {
                // Who looks at the result knows that the work is done.
                if (n.kind === "completed" && !n.read) void act(n.id,n.title,send => send("inboxRead",{ids:[n.id]}));
                app.open("automation",n.about ?? {list:true});
            },{data:{key:n.id + ":automation"}}),
            !brief && n.feature === "agent" && ["completed","failed","unknown"].includes(n.kind) && button("결과 보기",() => showResult(n),{data:{key:n.id + ":result"}}),
            n.attention && !n.answerable && n.state !== "unconfirmed" && button("확인",() => act(n.id,n.title,send => send("inboxRead",{ids:[n.id]})),{busy,data:{key:n.id + ":read"}}),
            (n.answerable && !(brief && n.reply) || n.state === "unconfirmed") && button("답변하지 않고 닫기",() => dismiss(n),{kind:"quiet",busy,data:{key:n.id + ":dismiss"}}),
        ];
    }
    /** On 홈 a notice is its question and the answers. Everything else comes when the user wants to say something of their own. */
    function short(n: Notice, first: boolean) {
        const busy = sending.has(n.id), known = brief!.names?.(n), choices = n.answerable ? n.choices ?? [] : [], blocked = () => unsendable(drafts.known(n.id) ?? "",8192,missing);
        const send = button("답변 보내기",() => answer(n),{blocked:blocked(),busy,data:{key:n.id + ":send"}}), text = textarea({rows:2,label:n.title + " 답변",placeholder:"답변",value:drafts.known(n.id),oninput(value) {
            if (composing.has(text)) return;
            if (value.trim()) drafts.set(n.id,value); else drafts.forget(n.id);
            setButton(send,{blocked:blocked()});
        }});
        const free = !!n.reply && n.answerable, open = expanded.has(n.id) || written(n);
        const own = h("div",{class:"inbox-own",hidden:!free || choices.length > 0 && !open},text,h("div",{class:"ui-actions"},send,button("답변하지 않고 닫기",() => dismiss(n),{kind:"quiet",busy,data:{key:n.id + ":dismiss"}})));
        const other = free && choices.length > 0 && button("다르게",() => { expanded.add(n.id); own.hidden = false; (other as HTMLElement).hidden = true; text.focus(); },{data:{key:n.id + ":other"}});
        if (other) other.hidden = !own.hidden;
        const session = n.session && ((n.project && app.sessionName?.(n.project,n.session)) || undefined), detail = known?.detail ?? [n.project && projects.get(n.project),session].filter(Boolean).join(" · ");
        const answers = choices.map((c,i) => button(c.label,() => answer(n,c.id),{busy,kind:first && !i ? "main" : "plain",data:{key:n.id + ":choice:" + c.id}}));
        const element = h("article",{class:"ui-group inbox-card",data:{id:n.id}},h("header",{class:"notice-head"},dot(noticeTone(n.kind,n.state)),h("h3",{},known?.title ?? kindText(n)),detail && h("span",{class:"ui-quiet ui-clip"},detail)),
            // With a name of its own above, the question itself is enough.
            h("p",{class:"inbox-text"},known && n.text || n.title),!known && n.text && n.text !== n.title && h("p",{class:"inbox-text ui-quiet"},n.text),noticeProgress(n.state),
            h("div",{class:"ui-actions"},...answers,other,...actions({...n,choices:undefined},undefined,true)),own);
        return {element,area:free ? text : undefined,send:free ? send : undefined};
    }
    /** The question itself stands in the conversation, with everything that belongs to it. */
    const ofSession = (s: Asking) => h("article",{class:"ui-group inbox-card",data:{id:s.id}},
        h("header",{class:"notice-head"},dot("wait"),h("h3",{},sessionState(s).label),s.projectName && h("span",{class:"ui-quiet ui-clip"},s.projectName)),
        h("p",{class:"inbox-text"},nameOf(s).name),h("div",{class:"ui-actions"},button("세션 열기",() => app.select({project:s.project,session:s.id}),{data:{key:s.id + ":session"}})));
    function card(n: Notice) {
        const blocked = () => unsendable(drafts.known(n.id) ?? "",8192,missing), shownResult = results.get(n.id), result = h("pre",{class:"inbox-text",hidden:shownResult === undefined},shownResult ?? "");
        const send = n.reply && button("답변 보내기",() => answer(n),{kind:"main",blocked:blocked(),busy:sending.has(n.id),data:{key:n.id + ":send"}});
        const text = n.reply && n.answerable && textarea({placeholder:n.choices ? "덧붙일 내용 (선택)" : "답변",label:n.title + " 답변",
            value:drafts.known(n.id),
            oninput(value) {
                if (text && composing.has(text)) return;
                if (value.trim()) drafts.set(n.id,value); else drafts.forget(n.id);
                if (send) setButton(send,{blocked:blocked()});
            }});
        const session = n.session && ((n.project && app.sessionName?.(n.project,n.session)) || n.session.slice(0,7));
        const place = [n.project && projects.get(n.project),session].filter(Boolean).join(" · ");
        const element = h("article",{class:"ui-group inbox-card" + (n.attention ? "" : " settled"),data:{id:n.id}},noticeHead(n),place && h("div",{class:"ui-quiet"},place),
            n.text && h("p",{class:"inbox-text"},n.text),noticeProgress(n.state),text,result,h("div",{class:"ui-actions"},...actions(n,send)));
        return {element,area:text || undefined,send:send || undefined};
    }
    const none = (text: string) => brief ? h("p",{class:"ui-quiet"},text) : empty(text,show.value === "attention" && notices.length ? {action:{label:"지난 알림 보기",key:"show-all",
        run() { touched = true; show.value = "all"; drawNow(); }}} : {});
    /** The focus was in a card that is drawn anew: the same button has it again. Without one the list has it, because the next card asks something else. */
    function focusAgain(id: string | undefined, before: HTMLElement) {
        const card = id === undefined ? undefined : cards.get(id)?.element;
        ([...card?.querySelectorAll<HTMLElement>("button,textarea") ?? []].find(e => e.tagName === before.tagName && e.ariaLabel === before.ariaLabel && (e.tagName === "TEXTAREA" || e.textContent === before.textContent) && !e.closest("[hidden]")) ?? list).focus({preventScroll:true});
    }
    const {now:drawNow,late:drawLater} = lateDrawing(list,draw);
    /** Unchanged cards stay in place, so focus and an open composition survive an update. One that is made anew under a press never gets its click. */
    function draw() {
        if (!found.value() || disposed) return;
        const allRows = shown(), rows = brief?.filter ? allRows.filter(n => brief.filter!(n)) : allRows, wanted: Node[] = [], active = document.activeElement as HTMLElement | null, held = [...cards].find(([,c]) => c.element.contains(active))?.[0], had = !!active && active !== list && (list.contains(active) || active === all);
        for (const [i,n] of rows.entries()) {
            const first = !i && !!brief?.lead, key = JSON.stringify([n,first,brief?.names?.(n),sending.has(n.id),n.project && projects.get(n.project),results.get(n.id)]), old = cards.get(n.id);
            if (old?.key !== key) { pendingDrafts.delete(n.id); cards.set(n.id,{key,...(brief ? short(n,first) : card(n))}); }
            wanted.push(cards.get(n.id)!.element);
        }
        // A session that also sent a notice is there already.
        const allSessions = brief ? unnoticedWaiting(notices,asking).filter(s => brief.shows({feature:"session",project:s.project,session:s.id})) : [];
        const sessions = brief?.filter ? allSessions.filter(s => brief.filter!({feature:"session",project:s.project,session:s.id})) : allSessions;
        for (const s of sessions) {
            const key = JSON.stringify([s.title,s.label,s.projectName,s.activity?.state]);
            if (cards.get(s.id)?.key !== key) cards.set(s.id,{key,element:ofSession(s)});
            wanted.push(cards.get(s.id)!.element);
        }
        for (const id of cards.keys()) if (![...rows,...sessions].some(n => n.id === id)) { cards.delete(id); pendingDrafts.delete(id); }
        if (!wanted.length && !brief?.silent) wanted.push(none(show.value === "attention" ? "확인할 알림이 없습니다." : "조건에 맞는 알림이 없습니다."));
        // First what is gone. Otherwise the cards after it would be taken out and put in again.
        for (const element of [...list.childNodes]) if (!wanted.includes(element)) element.remove();
        for (const [i,element] of wanted.entries()) if (list.childNodes[i] !== element) list.insertBefore(element,list.childNodes[i] ?? null);
        const text = "확인할 알림 " + notices.filter(n => n.attention && (!project.value || n.project === project.value)).length + "개";
        if (count.textContent !== text) count.textContent = text;
        all.hidden = !rows.some(confirmable);
        if (had && (active === all ? all.hidden : !list.contains(active))) focusAgain(held,active);
        const shownAttention = rows.filter(n => n.attention);
        brief?.count(allRows.filter(n => n.attention).length + allSessions.length,allRows.flatMap(n => n.session ? [n.session] : []),shownAttention.length + sessions.length,shownAttention);
        if (had && (document.activeElement === document.body || list.checkVisibility?.() === false)) brief?.left?.();
    }
    // The saved preference decides only how the list starts. Without it the list starts as usual.
    if (!brief) app.request<{inbox?: {showRead?: boolean}}>("settingsRead").then(s => { if (s.inbox?.showRead && !touched && root.contains(show)) { show.value = "all"; drawNow(); } },() => {});
    return {...reading.panel({dirty:() => drafts.written(),dispose() { disposed = true; ending.abort(); results.clear(); drafts.end(); root.replaceChildren(); }}),redraw:drawNow};
}
export const mount: PanelModule["mount"] = (root, app) => mountNotices(root,app);
