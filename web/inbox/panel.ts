import type { App, Panel, PanelModule } from "../app/contract";
import { area, button, h, message, when } from "../dashboard/dom";

interface Notice {
    id: string; kind: "question" | "approval" | "conflict" | "limit" | "completed" | "failed" | "unknown"; project?: string; session?: string; title: string; text?: string;
    choices?: {id: string; label: string}[]; reply?: boolean; feature: string; checkout?: string; at: number; revision: number; read: boolean;
    state: "open" | "answered" | "delivering" | "delivered" | "unconfirmed" | "undelivered" | "closed"; choice?: string; answerable: boolean; attention: boolean;
}
export const kinds: Record<Notice["kind"],string> = {question:"질문",approval:"승인",conflict:"충돌",limit:"한도",completed:"완료",failed:"실패",unknown:"상태 미확인"};
const states: Record<Notice["state"],string> = {open:"",answered:"답변을 저장했습니다. 받을 기능을 기다립니다.",delivering:"답변을 전달하는 중입니다. 에이전트가 다음에 확인할 때 받습니다.",
    delivered:"답변을 전달했습니다.",unconfirmed:"답변이 전달됐는지 확인하지 못했습니다. 상태를 확인한 뒤 다시 보내세요.",undelivered:"답변을 받을 세션이 먼저 끝났습니다.",closed:"닫은 알림입니다."};

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App): Panel => {
    area(root);
    let visible = false, abort: AbortController | undefined, notices: Notice[] = [], loaded = false;
    let projects = new Map<string,string>();
    /** Written but not sent. Kept while the list is redrawn. */
    const drafts = new Map<string,string>(), requests = new Map<string,{meaning: string; id: string}>(), sending = new Set<string>();
    const cards = new Map<string,{key: string; element: HTMLElement}>();
    let touched = false;
    const show = h("select",{ariaLabel:"표시할 알림",onchange:() => { touched = true; draw(); }},h("option",{value:"attention"},"확인 필요"),h("option",{value:"all"},"전체"),...Object.entries(kinds).map(([id,label]) => h("option",{value:id},label)));
    const project = h("select",{ariaLabel:"프로젝트",onchange:draw},h("option",{value:""},"모든 프로젝트"));
    const list = h("div",{class:"dash-main"}), empty = h("p",{class:"dash-empty"},"불러오는 중…"), count = h("span",{class:"dash-quiet",attrs:{role:"status"}});
    const all = button("모두 확인",() => void act("",async () => {
        const ids = shown().filter(n => !n.read && !n.answerable).map(n => n.id);
        for (let i = 0; i < ids.length; i += 1000) await app.request("inboxRead",{ids:ids.slice(i,i + 1000)});
    }));
    root.replaceChildren(h("div",{class:"dash-bar"},show,project,count,h("span",{class:"dash-space"}),all),list);
    list.append(empty);

    const shown = () => notices.filter(n => (!project.value || n.project === project.value) && (show.value === "all" || (show.value === "attention" ? n.attention || drafts.has(n.id) : n.kind === show.value)));
    async function act(id: string, run: () => Promise<unknown>) {
        if (sending.has(id)) return false;
        sending.add(id);
        draw();
        try { await run(); return true; }
        catch (error) { app.say(message(error),"error"); return false; }
        finally { sending.delete(id); await read(); draw(); }
    }
    async function answer(n: Notice, choice?: string) {
        const text = drafts.get(n.id)?.trim() || undefined, meaning = JSON.stringify([n.revision,choice,text]);
        // Sending the same answer again after a lost response is the same request.
        const earlier = requests.get(n.id), request = earlier?.meaning === meaning ? earlier : {meaning,id:crypto.randomUUID()};
        requests.set(n.id,request);
        if (await act(n.id,() => app.request("inboxAnswer",{id:n.id,requestId:request.id,revision:n.revision,...(choice === undefined ? {} : {choice}),...(text && n.reply ? {text} : {})}))) { drafts.delete(n.id); requests.delete(n.id); draw(); }
    }
    function card(n: Notice) {
        const busy = sending.has(n.id), result = h("pre",{class:"dash-text",hidden:true});
        const send = n.reply && button("답변 보내기",() => void answer(n),"dash-button main");
        const text = n.reply && n.answerable && h("textarea",{maxLength:8192,placeholder:n.choices ? "덧붙일 내용 (선택)" : "답변",ariaLabel:n.title + " 답변",value:drafts.get(n.id) ?? "",oninput:() => {
            if (text && text.value.trim()) drafts.set(n.id,text.value); else drafts.delete(n.id);
            if (send) send.disabled = busy || !drafts.has(n.id);
        }});
        if (send) send.disabled = busy || !drafts.has(n.id);
        const element = h("article",{class:"dash-card" + (n.attention ? "" : " settled"),data:{id:n.id}},
            h("header",{},h("i",{class:"dash-dot " + (n.state === "open" ? n.kind : n.state)}),h("h3",{class:"dash-clip"},n.title),h("span",{class:"dash-quiet"},kinds[n.kind] + " · " + when(n.at))),
            h("div",{class:"dash-quiet"},[n.project ? projects.get(n.project) ?? "" : "",n.session ? (n.project && app.sessionName?.(n.project,n.session)) || n.session.slice(0,7) : ""].filter(Boolean).join(" · ")),
            n.text && h("p",{class:"dash-text"},n.text),
            states[n.state] && h("p",{class:n.state === "unconfirmed" || n.state === "undelivered" ? "dash-warning" : "dash-quiet"},states[n.state]),
            text,result,
            h("div",{class:"dash-actions"},...(n.answerable ? n.choices ?? [] : []).map(c => { const b = button(c.label,() => void answer(n,c.id),"dash-button main"); b.disabled = busy; return b; }),
                n.answerable && send,
                n.state === "unconfirmed" && button("다시 보내기",() => void app.confirm({title:"답변을 다시 보낼까요?",text:"이미 전달됐다면 같은 답변을 두 번 받게 됩니다.",action:"다시 보내기"}).then(yes => { if (yes) void act(n.id,() => app.request("inboxRedeliver",{id:n.id})); })),
                n.project && n.session && button("세션 열기",() => app.select({project:n.project,session:n.session})),
                n.checkout && n.state === "open" && button("Git 열기",() => app.open("git",{project:n.project,checkout:n.checkout})),
                n.feature === "integration" && n.state === "open" && button("연동 설정 열기",() => app.open("integrations")),
                n.feature === "automation" && button("자동화 열기",() => app.open("automation")),
                n.feature === "agent" && ["completed","failed","unknown"].includes(n.kind) && button("결과 보기",() => void app.request<{result: string}>("inboxResult",{id:n.id}).then(r => { result.textContent = r.result || "남긴 내용이 없습니다."; result.hidden = false; },error => app.say(message(error),"error"))),
                n.attention && !n.answerable && n.state !== "unconfirmed" && button("확인",() => void act(n.id,() => app.request("inboxRead",{ids:[n.id]}))),
                (n.answerable || n.state === "unconfirmed") && button("답변하지 않고 닫기",() => void act(n.id,() => app.request("inboxDismiss",{id:n.id})).then(done => { if (done) drafts.delete(n.id); }))));
        return element;
    }
    /** Unchanged cards stay in place, so focus and an open composition survive an update. */
    function draw() {
        const rows = shown(), wanted: Node[] = [];
        for (const n of rows) {
            const key = JSON.stringify([n,sending.has(n.id),n.project && projects.get(n.project)]), old = cards.get(n.id);
            if (old?.key !== key) cards.set(n.id,{key,element:card(n)});
            wanted.push(cards.get(n.id)!.element);
        }
        for (const id of cards.keys()) if (!rows.some(n => n.id === id)) cards.delete(id);
        if (!rows.length) {
            if (loaded) empty.textContent = show.value === "attention" ? "확인할 알림이 없습니다." : "조건에 맞는 알림이 없습니다.";
            wanted.push(empty);
        }
        for (const [i,element] of wanted.entries()) if (list.childNodes[i] !== element) list.insertBefore(element,list.childNodes[i] ?? null);
        while (list.childNodes.length > wanted.length) list.lastChild!.remove();
        const waiting = notices.filter(n => n.attention).length;
        count.textContent = loaded ? "확인 필요 " + waiting + "개" : "";
        all.hidden = !rows.some(n => !n.read && !n.answerable);
    }
    async function read() {
        if (!visible) return;
        abort?.abort();
        const mine = abort = new AbortController();
        try {
            const [found,names] = await Promise.all([app.request<{notices: Notice[]}>("inboxList",{},mine.signal),app.request<{projects: {id: string; name: string}[]}>("projectList",{archived:true},mine.signal)]);
            if (mine.signal.aborted) return;
            notices = found.notices;
            loaded = true;
            for (const id of drafts.keys()) if (!notices.some(n => n.id === id && n.answerable)) drafts.delete(id);
            if (names.projects.length !== projects.size || names.projects.some(p => projects.get(p.id) !== p.name)) {
                projects = new Map(names.projects.map(p => [p.id,p.name]));
                const chosen = project.value;
                project.replaceChildren(h("option",{value:""},"모든 프로젝트"),...names.projects.map(p => h("option",{value:p.id},p.name)));
                project.value = projects.has(chosen) ? chosen : "";
            }
            draw();
        } catch (error) {
            if (mine.signal.aborted) return;
            if (loaded) app.say(message(error),"error"); else empty.replaceChildren(message(error) + " ",button("다시 시도",() => void read()));
        }
    }
    const unwatch = app.onEvents(["inbox.changed"],() => void read());
    // The saved preference decides only how the list starts.
    app.request<{inbox?: {showRead?: boolean}}>("settingsRead").then(s => { if (s.inbox?.showRead && !touched && root.contains(show)) { show.value = "all"; draw(); } },() => {});
    return {
        setVisible(next) { if (next === visible) return; visible = next; if (visible) void read(); else abort?.abort(); },
        dirty: () => drafts.size > 0,
        dispose() { visible = false; abort?.abort(); unwatch(); root.replaceChildren(); root.classList.remove("dash-root"); },
    };
};
