import "./panel.css";
import type { App, Panel, PanelModule, Send } from "../app/contract";
import { hasAutomation } from "../app/offered";
import { createReading } from "../app/reading";
// The first view shows this panel, so it takes the parts one by one. The list of all parts brings all of them.
import { dot } from "../ui/atoms/badge";
import { button, setButton } from "../ui/atoms/button";
import { textarea } from "../ui/atoms/input";
import { select, setOptions } from "../ui/molecules/select";
import { h, type Child } from "../ui/element";
import { empty } from "../ui/molecules/empty";
import { noticeHead, noticeKinds, noticeProgress, noticeTone, type NoticeKind, type NoticeState } from "./parts/notice";

interface Notice {
    id: string; kind: NoticeKind; state: NoticeState; project?: string; session?: string; title: string; text?: string;
    choices?: {id: string; label: string}[]; reply?: boolean; feature: string; checkout?: string; at: number; revision: number; read: boolean;
    answerable: boolean; attention: boolean;
}
const everyProject = {value:"",label:"모든 프로젝트"}, missing = "답변을 먼저 입력하세요.";

/** A part of another page that has its own heading: only what waits for the user. */
export interface Brief {
    /** It hears how many there are, and which sessions they are of. */
    count(number: number, sessions: string[]): void;
    /** Whether this place shows the notice. `key` changes with what it answers. */
    shows(notice: Pick<Notice,"feature" | "project" | "session">): boolean;
    key(): string;
    /** What the notice is about, for a place that knows it better than the session does. */
    names?(notice: Pick<Notice,"feature" | "project" | "session">): {title: string; detail: string; open?(): void} | undefined;
    /** The first answer of the first notice is the main button of the page. */
    lead?: boolean;
    /** Says nothing without a notice. */
    silent?: boolean;
}
export function mountNotices(root: HTMLElement, app: App, brief?: Brief): Panel {
    let notices: Notice[] = [], projects = new Map<string,string>();
    /** Written but not sent. Kept while the list is redrawn. */
    const drafts = new Map<string,string>(), requests = new Map<string,{meaning: string; id: string}>(), sending = new Set<string>();
    const cards = new Map<string,{key: string; element: HTMLElement}>();
    let touched = false;
    const show = select([{value:"attention",label:"확인 필요"},{value:"all",label:"전체"},...Object.entries(noticeKinds).map(([value,label]) => ({value,label}))],
        {value:"attention",label:"표시할 알림",onchange() { touched = true; draw(); }});
    const project = select([everyProject],{label:"프로젝트",onchange:() => draw()});
    const count = h("span",{class:"ui-quiet",attrs:{role:"status"}}), problem = h("div"), list = h("div",{class:"inbox-list"});
    const all = button("모두 확인",() => act("","모두 확인",async send => {
        const ids = shown().filter(n => !n.read && !n.answerable).map(n => n.id);
        for (let i = 0; i < ids.length; i += 1000) await send("inboxRead",{ids:ids.slice(i,i + 1000)});
    }));
    all.hidden = true;
    root.replaceChildren(brief ? h("div",{class:"inbox-brief"},problem,list) : h("div",{class:"inbox"},h("div",{class:"inbox-bar"},show,project,count,all),problem,list));
    const reading = createReading(app), found = reading.reader({of:() => brief?.key() ?? "all",place:problem,events:["inbox.changed"],
        async read(_all,signal) {
            const [{notices},{projects}] = await Promise.all([app.request<{notices: Notice[]}>("inboxList",{},signal),
                app.request<{projects: {id: string; name: string}[]}>("projectList",{archived:true},signal)]);
            return {notices,projects};
        },
        draw(now) {
            if (!now) return;
            notices = now.notices;
            for (const id of drafts.keys()) if (!notices.some(n => n.id === id && n.answerable)) drafts.delete(id);
            if (now.projects.length !== projects.size || now.projects.some(p => projects.get(p.id) !== p.name)) {
                projects = new Map(now.projects.map(p => [p.id,p.name]));
                setOptions(project,[everyProject,...now.projects.map(p => ({value:p.id,label:p.name}))]);
            }
            draw();
        }});

    function shown() {
        const wanted = (n: Notice) => show.value === "all" || (show.value === "attention" ? n.attention || drafts.has(n.id) : n.kind === show.value);
        return notices.filter(n => (!brief || brief.shows(n)) && (!project.value || n.project === project.value) && wanted(n));
    }
    async function act(id: string, title: string, run: (send: Send) => Promise<unknown>) {
        if (sending.has(id)) return false;
        sending.add(id);
        draw();
        try {
            await app.change({about:"알림 ‘" + title + "’",done:() => "처리했습니다.",
                run:send => found.during(() => run(send).finally(() => sending.delete(id)))});
            return true;
        } catch (error) {
            app.failed(error,{check:found.refresh});
            return false;
        } finally { draw(); }
    }
    async function answer(n: Notice, choice?: string) {
        const text = drafts.get(n.id)?.trim() || undefined, meaning = JSON.stringify([n.revision,choice,text]);
        // Sending the same answer again after a lost response is the same request.
        const earlier = requests.get(n.id), request = earlier?.meaning === meaning ? earlier : {meaning,id:crypto.randomUUID()};
        requests.set(n.id,request);
        const params = {id:n.id,requestId:request.id,revision:n.revision,...(choice === undefined ? {} : {choice}),...(text && n.reply ? {text} : {})};
        if (!await act(n.id,n.title,send => send("inboxAnswer",params))) return;
        drafts.delete(n.id);
        requests.delete(n.id);
        draw();
    }
    async function again(n: Notice) {
        const sure = await app.confirm({title:"답변을 다시 보낼까요?",text:"이미 전달됐다면 같은 답변을 두 번 받게 됩니다.",action:"다시 보내기"});
        if (sure) await act(n.id,n.title,send => send("inboxRedeliver",{id:n.id}));
    }
    async function dismiss(n: Notice) {
        if (await act(n.id,n.title,send => send("inboxDismiss",{id:n.id}))) drafts.delete(n.id);
    }
    /** The actions that answer the notice come first, then the ways to the place it is about. */
    function actions(n: Notice, send: Child, result: HTMLElement, brief = false): Child[] {
        const busy = sending.has(n.id), open = n.state === "open";
        async function showResult() {
            try { result.textContent = (await app.request<{result: string}>("inboxResult",{id:n.id})).result || "남긴 내용이 없습니다."; result.hidden = false; }
            catch (error) { app.failed(error); }
        }
        return [
            ...(n.answerable ? n.choices ?? [] : []).map(c => button(c.label,() => answer(n,c.id),{busy})),
            n.answerable && send,
            n.state === "unconfirmed" && button("다시 보내기",() => again(n),{busy}),
            n.project && n.session && button("세션 열기",() => app.select({project:n.project,session:n.session}),{kind:brief ? "quiet" : "plain"}),
            n.checkout && open && button("변경 열기",() => app.open("git",{project:n.project,checkout:n.checkout})),
            n.feature === "integration" && open && hasAutomation() && button("연동 설정 열기",() => app.open("integrations")),
            n.feature === "automation" && hasAutomation() && button("자동화 열기",() => app.open("automation")),
            !brief && n.feature === "agent" && ["completed","failed","unknown"].includes(n.kind) && button("결과 보기",showResult),
            n.attention && !n.answerable && n.state !== "unconfirmed" && button("확인",() => act(n.id,n.title,send => send("inboxRead",{ids:[n.id]})),{busy}),
            (n.answerable && !(brief && n.reply) || n.state === "unconfirmed") && button("답변하지 않고 닫기",() => dismiss(n),{kind:"quiet",busy}),
        ];
    }
    /** On 홈 a notice is its question and the answers. Everything else comes when the user wants to say something of their own. */
    function short(n: Notice, first: boolean) {
        const busy = sending.has(n.id), known = brief!.names?.(n), choices = n.answerable ? n.choices ?? [] : [], blocked = () => drafts.has(n.id) ? "" : missing;
        const send = button("답변 보내기",() => answer(n),{blocked:blocked(),busy}), text = textarea({rows:2,max:8192,label:n.title + " 답변",placeholder:"답변",value:drafts.get(n.id),oninput(value) {
            if (value.trim()) drafts.set(n.id,value); else drafts.delete(n.id);
            setButton(send,{blocked:blocked()});
        }});
        const free = !!n.reply && n.answerable, own = h("div",{class:"inbox-own",hidden:!free || choices.length > 0 && !drafts.has(n.id)},text,h("div",{class:"ui-actions"},send,button("답변하지 않고 닫기",() => dismiss(n),{kind:"quiet",busy})));
        const other = free && choices.length > 0 && button("다르게",() => { own.hidden = false; (other as HTMLElement).hidden = true; text.focus(); });
        if (other) other.hidden = !own.hidden;
        const session = n.session && ((n.project && app.sessionName?.(n.project,n.session)) || undefined), detail = known?.detail ?? [n.project && projects.get(n.project),session].filter(Boolean).join(" · ");
        const answers = choices.map((c,i) => button(c.label,() => answer(n,c.id),{busy,kind:first && !i ? "main" : "plain"}));
        return h("article",{class:"ui-group inbox-card",data:{id:n.id}},h("header",{class:"notice-head"},dot(noticeTone(n.kind,n.state)),h("h3",{},known?.title ?? noticeKinds[n.kind]),detail && h("span",{class:"ui-quiet ui-clip"},detail)),
            // With a name of its own above, the question itself is enough.
            h("p",{class:"inbox-text"},known && n.text || n.title),!known && n.text && n.text !== n.title && h("p",{class:"inbox-text ui-quiet"},n.text),noticeProgress(n.state),
            h("div",{class:"ui-actions"},...answers,other,...actions({...n,choices:undefined},undefined,h("pre"),true)),own);
    }
    function card(n: Notice) {
        const blocked = () => drafts.has(n.id) ? "" : missing, result = h("pre",{class:"inbox-text",hidden:true});
        const send = n.reply && button("답변 보내기",() => answer(n),{kind:"main",blocked:blocked(),busy:sending.has(n.id)});
        const text = n.reply && n.answerable && textarea({max:8192,placeholder:n.choices ? "덧붙일 내용 (선택)" : "답변",label:n.title + " 답변",
            value:drafts.get(n.id),
            oninput(value) {
                if (value.trim()) drafts.set(n.id,value); else drafts.delete(n.id);
                if (send) setButton(send,{blocked:blocked()});
            }});
        const session = n.session && ((n.project && app.sessionName?.(n.project,n.session)) || n.session.slice(0,7));
        const place = [n.project && projects.get(n.project),session].filter(Boolean).join(" · ");
        return h("article",{class:"ui-group inbox-card" + (n.attention ? "" : " settled"),data:{id:n.id}},noticeHead(n),place && h("div",{class:"ui-quiet"},place),
            n.text && h("p",{class:"inbox-text"},n.text),noticeProgress(n.state),text,result,h("div",{class:"ui-actions"},...actions(n,send,result)));
    }
    const none = (text: string) => brief ? h("p",{class:"ui-quiet"},text) : empty(text,show.value === "attention" && notices.length ? {action:{label:"지난 알림 보기",
        run() { touched = true; show.value = "all"; draw(); }}} : {});
    /** Unchanged cards stay in place, so focus and an open composition survive an update. */
    function draw() {
        if (!found.value()) return;
        const rows = shown(), wanted: Node[] = [];
        for (const [i,n] of rows.entries()) {
            const first = !i && !!brief?.lead, key = JSON.stringify([n,first,brief?.names?.(n),sending.has(n.id),n.project && projects.get(n.project)]), old = cards.get(n.id);
            if (old?.key !== key) cards.set(n.id,{key,element:brief ? short(n,first) : card(n)});
            wanted.push(cards.get(n.id)!.element);
        }
        for (const id of cards.keys()) if (!rows.some(n => n.id === id)) cards.delete(id);
        if (!rows.length && !brief?.silent) wanted.push(none(show.value === "attention" ? "확인할 알림이 없습니다." : "조건에 맞는 알림이 없습니다."));
        // First what is gone. Otherwise the cards after it would be taken out and put in again.
        for (const element of [...list.childNodes]) if (!wanted.includes(element)) element.remove();
        for (const [i,element] of wanted.entries()) if (list.childNodes[i] !== element) list.insertBefore(element,list.childNodes[i] ?? null);
        brief?.count(rows.filter(n => n.attention).length,rows.flatMap(n => n.session ? [n.session] : []));
        const text = "확인 필요 " + notices.filter(n => n.attention).length + "개";
        if (count.textContent !== text) count.textContent = text;
        all.hidden = !rows.some(n => !n.read && !n.answerable);
    }
    // The saved preference decides only how the list starts. Without it the list starts as usual.
    if (!brief) app.request<{inbox?: {showRead?: boolean}}>("settingsRead").then(s => { if (s.inbox?.showRead && !touched && root.contains(show)) { show.value = "all"; draw(); } },() => {});
    return reading.panel({dirty:() => drafts.size > 0,dispose() { root.replaceChildren(); }});
}
export const mount: PanelModule["mount"] = (root, app) => mountNotices(root,app);
