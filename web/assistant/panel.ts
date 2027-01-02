import "./panel.css";
import { RequestError, type App, type Panel, type Send } from "../app/contract";
import { arrange, setText } from "../app/dom";
import { createTexts, joinTexts } from "../app/drafts";
import { isSafe, keep, leave, onLeft, take } from "../app/written";
import { explain, explainLine, type Next } from "../app/errors";
import { nextButton } from "../app/failure";
import { createReading } from "../app/reading";
import { clipText } from "../app/text";
import { runtimes } from "../app/labels";
import { button, iconButton, setButton } from "../ui/atoms/button";
import { input, textarea, tooLong } from "../ui/atoms/input";
import { h, newId } from "../ui/element";
import { pressing } from "../ui/organisms/late";
import { draw as drawEntry, result, holdAsked, isAsked, revealAsked, type Acts, type Around } from "./entry";
import { joined, missedText, statusText, type Conversation, type Entry, type Going, type Page } from "./model";

const numbered = new RegExp(" · (?:" + Object.values(runtimes).join("|") + ") \\d+$");
const examples = ["지금 어떤 일이 진행 중이야?","어제 하던 일을 이어서 해 줘","테스트가 왜 실패하는지 찾아 줘"];
const day = (at: number) => {
    const date = new Date(at), ago = Math.round((new Date().setHours(0,0,0,0) - new Date(at).setHours(0,0,0,0)) / 86400000);
    return ago === 0 ? "오늘" : ago === 1 ? "어제" : date.toLocaleDateString("ko-KR",{month:"long",day:"numeric",weekday:"long"});
};

/** The one conversation with the main agent. It has no end and no list of earlier ones: what was said before stands above. */
export interface Aside {
    /** Called when the user goes to the conversation, by its button or by saying something. */
    open(): void;
    back(): void;
}
/** `aside`: something else can stand in front of it. Then only the place to write is there, until the user turns to it. */
export function mountAssistant(root: HTMLElement, app: App, aside?: Aside): Panel & {setAside(on: boolean, returns?: boolean): void} {
    let behind = false;

    let known: Entry[] = [], more = false, work: Record<string,Going> = {}, rules: Record<string,boolean> = {}, names = new Map<string,string>();
    let visible = false, disposed = false, busy = false, writing = false, agreedLocal = false, loading = false, calm = true, readFailed = false, told = "";
    let olderAbort: AbortController | undefined, needDraw = false, pendingToEnd = false;
    let deferredCard: HTMLElement | undefined;
    let composing = false, pendingDraft = "";
    const cardComposing = new WeakMap<HTMLTextAreaElement,{id: string; base: string | undefined; initial: string}>();
    const composingIds = new Map<string,HTMLTextAreaElement>(), deferredWritten = new Set<string>(), remembered = new Map<string,Entry>();
    let syncingDraft = false;
    const syncInput = (ta: HTMLTextAreaElement) => {
        syncingDraft = true;
        try { ta.dispatchEvent(new Event("input")); }
        finally { syncingDraft = false; }
    };
    const closed = new AbortController();
    /** How far the user had read when they came. It stays while they look, although CCC knows by then that they saw the rest. */
    let came: {seen?: string; text: string} | undefined;
    let found: Page | undefined, foundQuery = "", lastReadFoundQuery = "", searchScroll: "top" | "end" | undefined, keepScroll = false;
    const sending = new Map<string,{text: string; at: number; failed?: string; next?: Next; /** The server has taken it. */ arrived?: true}>(), cards = new Map<string,{key: string; element: HTMLElement}>(), written = createTexts("assistant-answer",(_,id) => {
        if (composingIds.has(id)) { deferredWritten.add(id); return; }
        let needsDraw = false;
        const active = document.activeElement, item = known.find(e => e.id === id) ?? found?.entries.find(e => e.id === id);
        const draft = written.known(id), next = draft ?? (item?.kind === "offer" ? item.text : "");
        for (const cardKey of [id,"found:" + id]) {
            const entry = cards.get(cardKey);
            if (!entry) continue;
            if (active && entry.element.contains(active)) {
                if (active instanceof HTMLTextAreaElement) {
                    const prevVal = active.value;
                    if (prevVal !== next) {
                        const start = active.selectionStart, end = active.selectionEnd;
                        const delta = prevVal && next.endsWith(prevVal) ? next.length - prevVal.length : undefined;
                        active.value = next;
                        if (typeof active.setSelectionRange === "function") {
                            if (delta !== undefined && start !== null && end !== null) active.setSelectionRange(start + delta,end + delta);
                            else active.setSelectionRange(next.length,next.length);
                        }
                        syncInput(active);
                    }
                } else {
                    const ta = entry.element.querySelector("textarea");
                    if (ta) {
                        revealAsked(ta,draft);
                        if (ta.value !== next) { ta.value = next; syncInput(ta); }
                    }
                    entry.key = "";
                    needsDraw = true;
                }
            } else {
                cards.delete(cardKey);
                needsDraw = true;
            }
        }
        if (needsDraw) draw();
    });
    const title = h("h2",{}), status = h("span",{class:"talk-status",attrs:{role:"status"}}), missed = h("p",{class:"ui-quiet",hidden:true}), problem = h("div",{class:"talk-problem"});
    const log = h("div",{class:"talk-log",tabIndex:0,attrs:{role:"log","aria-label":"메인 에이전트와 나눈 대화"}});
    const older = button("이전 대화 보기",() => { void loadOlder(); },{kind:"quiet"});
    older.classList.add("talk-older");
    const terminal = iconButton("terminal","터미널에서 보기",() => acts.terminal?.()), finder = iconButton("search","대화에서 찾기",() => find(search.hidden !== false));
    const stop = button("멈추기",() => act("멈추기",send => send("assistantStop")),{kind:"quiet"}), unlock = button("터미널 열기",() => acts.terminal?.(),{kind:"quiet"});
    let typed: ReturnType<typeof setTimeout> | undefined, searchAbort: AbortController | undefined, searchSeq = 0, searchDirty = false;
    function cancelSearch(retry = false) {
        const pending = typed !== undefined || searchAbort !== undefined;
        clearTimeout(typed);
        typed = undefined;
        searchSeq++;
        searchAbort?.abort();
        searchAbort = undefined;
        searchDirty = retry ? searchDirty || pending : false;
    }
    const words = input({type:"search",label:"대화에서 찾기",placeholder:"찾을 말",max:200,oninput() { clearTimeout(typed); typed = setTimeout(() => void look(),250); }});
    const searchQuery = () => clipText(words.value.trim(),200);
    const search = h("div",{class:"talk-search",id:newId(),hidden:true},words);
    finder.setAttribute("aria-expanded","false");
    finder.setAttribute("aria-controls",search.id);
    const begin = h("div",{hidden:true},h("p",{class:"ui-quiet"},"할 일을 말하면 알맞은 프로젝트의 스레드에 맡기고, 끝나거나 결정이 필요하면 여기서 먼저 알려 드립니다."),
        h("div",{class:"talk-examples"},...examples.map(text => button(text,() => { pendingDraft = ""; field.value = text; changed(); field.focus(); }))));
    const field = textarea({rows:1,label:"메인 에이전트에게 부탁하기",placeholder:"할 일을 말해 주세요",oninput:changed});
    const submit = iconButton("up","보내기",() => { void write(); }), over = h("p",{class:"ui-problem",hidden:true,attrs:{role:"status"}});
    submit.classList.add("talk-send");
    const talk = iconButton("messages","메인 에이전트와 나눈 대화",() => aside?.open()), back = button("돌아가기",() => aside?.back(),{kind:"quiet"});
    talk.classList.add("talk-open");
    talk.hidden = back.hidden = true;
    const reading = createReading(app);
    root.classList.add("assistant");
    const writeBox = h("div",{class:"talk-write"},field,talk,submit);
    root.replaceChildren(h("header",{},title,back,finder,terminal),search,problem,log,missed,h("div",{class:"talk-now"},status,unlock,stop),over,writeBox,begin);
    unlock.hidden = stop.hidden = terminal.hidden = true;
    const pressed = pressing(log,() => { draw(); });

    const pageMax = 100;
    const isMutable = (e: Entry) =>
        e.kind === "user" && e.reach !== "read"
        || e.kind === "report" && e.reach !== "read"
        || e.kind === "question" && (e.answer === undefined || e.reach !== "read")
        || e.kind === "offer" && (e.answer === undefined || e.answer === "yes" && e.reach !== "read");
    const hasLiveRef = (entries: Entry[]) => entries.some(e => e.kind === "work" || e.kind === "report" || e.kind === "automation" || isMutable(e));
    let freshSeq = 0, lastReadAt = 0;
    const entryFreshAt = new Map<string,number>(), workFresh = new Map<string,number>(), ruleFresh = new Map<string,number>();
    const reachRank = (r?: string) => r === "read" ? 3 : r === "handed" ? 2 : r === "waiting" ? 1 : r === "unsure" ? 0 : -1;
    const isMonotonicallyNewer = (existing: Entry, incoming: Entry): boolean => {
        if (existing.kind !== incoming.kind) return true;
        if (existing.kind === "question" && incoming.kind === "question") {
            if (existing.answer !== undefined && incoming.answer === undefined) return false;
            if (existing.answer !== undefined && incoming.answer !== undefined && reachRank(incoming.reach) < reachRank(existing.reach)) {
                if (existing.reach === "read" || incoming.reach !== "unsure") return false;
            }
        } else if (existing.kind === "offer" && incoming.kind === "offer") {
            if (existing.answer !== undefined && incoming.answer === undefined) return false;
            if (existing.answer !== undefined && incoming.answer !== undefined && reachRank(incoming.reach) < reachRank(existing.reach)) {
                if (existing.reach === "read" || incoming.reach !== "unsure") return false;
            }
        } else if (existing.kind === "user" && incoming.kind === "user") {
            if (existing.reach !== "unsure" && reachRank(incoming.reach) < reachRank(existing.reach)) {
                if (existing.reach === "read" || incoming.reach !== "unsure") return false;
            }
        } else if (existing.kind === "report" && incoming.kind === "report") {
            if (existing.reach === "read" && incoming.reach !== "read") return false;
        }
        return true;
    };
    const reconcileEntry = (existing: Entry | undefined, incoming: Entry, incomingSeq: number): Entry => {
        const knownSeq = entryFreshAt.get(incoming.id) ?? 0;
        if (!existing) {
            if (incomingSeq > knownSeq) entryFreshAt.set(incoming.id,incomingSeq);
            return incoming;
        }
        if (incomingSeq < knownSeq || !isMonotonicallyNewer(existing,incoming)) return existing;
        entryFreshAt.set(incoming.id,incomingSeq);
        if (incomingSeq > knownSeq) remembered.delete(incoming.id);
        return incoming;
    };
    const reconcileWork = (current: Record<string,Going>, incoming: Record<string,Going>, incomingSeq: number, replaceMissing = false): Record<string,Going> => {
        const next: Record<string,Going> = replaceMissing ? {} : {...current};
        if (replaceMissing) {
            for (const [id,val] of Object.entries(current)) {
                if ((workFresh.get(id) ?? 0) > incomingSeq) next[id] = val;
            }
        }
        for (const [id,val] of Object.entries(incoming)) {
            if (incomingSeq >= (workFresh.get(id) ?? 0)) {
                workFresh.set(id,incomingSeq);
                next[id] = val;
            } else if (id in current) {
                next[id] = current[id];
            }
        }
        return next;
    };
    const applyRules = (current: Record<string,boolean>, incoming: Record<string,boolean>, covered: Iterable<string>, incomingSeq: number, replaceMissing = false): Record<string,boolean> => {
        const next: Record<string,boolean> = replaceMissing ? {} : {...current};
        if (replaceMissing) {
            for (const [id,val] of Object.entries(current)) {
                if ((ruleFresh.get(id) ?? 0) > incomingSeq) next[id] = val;
            }
        }
        for (const id of covered) {
            if (incomingSeq >= (ruleFresh.get(id) ?? 0)) {
                ruleFresh.set(id,incomingSeq);
                delete next[id];
            }
        }
        for (const [id,val] of Object.entries(incoming)) {
            if (incomingSeq >= (ruleFresh.get(id) ?? 0)) {
                ruleFresh.set(id,incomingSeq);
                next[id] = val;
            } else if (id in current) {
                next[id] = current[id];
            }
        }
        return next;
    };
    const reader = reading.reader({of:() => "all",place:problem,every:() => calm ? 30000 : 5000,
        events:["assistant.changed","task.changed","session.*","agent.*","inbox.changed","project.*","automation.rules"],
        async read(_all,signal) {
            if (readFailed) { readFailed = false; syncSubmit(); }
            const startedAt = ++freshSeq;
            try {
                const reqParams = known.length > 40 ? {size:Math.min(known.length,pageMax)} : {};
                const [now,{projects}] = await Promise.all([app.request<Conversation>("assistantRead",reqParams,signal),
                    app.request("projectList",{archived:true},signal)]);
                const allWork: Record<string,Going> = {...now.work};
                const allRules: Record<string,boolean> = {...now.rules};
                const coveredRuleIds = new Set(now.entries.flatMap(e => e.kind === "automation" ? [e.rule] : []));
                const refreshedOlder: Entry[] = [];
                let splitAt = now.entries.length ? known.findIndex(e => e.id === now.entries[0].id) : -1;
                let cursor: string | undefined = now.entries[0]?.id;
                const seenCursors = new Set<string>();
                while (splitAt > 0 && cursor && !seenCursors.has(cursor) && hasLiveRef(known.slice(0,splitAt))) {
                    seenCursors.add(cursor);
                    const olderPage: Page = await app.request<Page>("assistantRead",{before:cursor,size:Math.min(splitAt,pageMax)},signal);
                    if (!olderPage.entries.length) break;
                    for (const [k,v] of Object.entries(olderPage.work)) if (!(k in allWork)) allWork[k] = v;
                    for (const [k,v] of Object.entries(olderPage.rules)) if (!(k in allRules)) allRules[k] = v;
                    for (const e of olderPage.entries) {
                        if (e.kind === "automation") coveredRuleIds.add(e.rule);
                        refreshedOlder.push(e);
                    }
                    cursor = olderPage.entries[0].id;
                    const nextSplit = known.findIndex(e => e.id === cursor);
                    if (nextSplit < 0 || nextSplit >= splitAt) break;
                    splitAt = nextSplit;
                }
                let foundRefresh: Page | undefined;
                const coveredIds = new Set([...now.entries.map(e => e.id),...refreshedOlder.map(e => e.id)]);
                const activeQuery = !search.hidden && found ? foundQuery : "";
                if (activeQuery && found && found.entries.some(e => !coveredIds.has(e.id) && hasLiveRef([e]))) {
                    foundRefresh = await app.request<Page>("assistantSearch",{words:activeQuery},signal).catch(() => undefined);
                    if (search.hidden || foundQuery !== activeQuery) foundRefresh = undefined;
                }
                const foundCoveredRules = foundRefresh ? foundRefresh.entries.flatMap(e => e.kind === "automation" ? [e.rule] : []) : [];
                if (!signal.aborted && visible && !disposed) {
                    came ??= {...(now.seen === undefined ? {} : {seen:now.seen}),text:missedText(now.missed)};
                    lastReadAt = startedAt;
                    lastReadFoundQuery = foundRefresh ? activeQuery : "";
                }
                // Which of them the user saw last changes nothing that is drawn.
                const {seen:_seen,missed:_missed,...shown} = now;
                return {
                    ...shown,
                    work:allWork,
                    rules:allRules,
                    coveredRules:[...coveredRuleIds],
                    olderEntries:refreshedOlder,
                    foundEntries:foundRefresh?.entries ?? [],
                    foundWork:foundRefresh?.work ?? {},
                    foundRules:foundRefresh?.rules ?? {},
                    foundCoveredRules,
                    came,
                    projects:projects.map(p => [p.id,p.name] as const),
                };
            } catch (error) {
                if (!signal.aborted && !disposed) { readFailed = true; syncSubmit(); }
                throw error;
            }
        },
        draw(now) {
            if (!now) { syncSubmit(); return; }
            readFailed = false;
            calm = now.status.state === "idle" || now.status.state === "off";
            const readSeq = lastReadAt;
            const prevKnown = new Map(known.map(e => [e.id,e]));
            const prevFound = new Map(found?.entries.map(e => [e.id,e]) ?? []);
            const sameFound = !!found && lastReadFoundQuery === foundQuery;
            const freshMap = new Map<string,Entry>();
            for (const e of [...now.entries,...now.olderEntries,...(sameFound ? now.foundEntries : [])]) {
                freshMap.set(e.id,reconcileEntry(freshMap.get(e.id) ?? prevKnown.get(e.id) ?? prevFound.get(e.id) ?? remembered.get(e.id),e,readSeq));
            }
            const mergedNewest = now.entries.map(e => freshMap.get(e.id) ?? e);
            const next = joined(known,mergedNewest);
            if (!next.kept) more = now.more;
            known = next.entries.map(e => freshMap.get(e.id) ?? e);
            const knownRules: Record<string,boolean> = {...now.rules};
            if (sameFound) {
                for (const id of now.foundCoveredRules) {
                    if (id in now.foundRules) {
                        if (id in knownRules || id in rules || now.coveredRules.includes(id)) knownRules[id] = now.foundRules[id];
                    } else {
                        delete knownRules[id];
                    }
                }
            }
            const knownCoveredRules = sameFound
                ? [...now.coveredRules,...now.foundCoveredRules.filter(id => !(id in now.foundRules) || id in knownRules || now.coveredRules.includes(id))]
                : now.coveredRules;
            if (next.kept) {
                work = reconcileWork(work,now.work,readSeq);
                rules = applyRules(rules,knownRules,knownCoveredRules,readSeq);
            } else {
                work = reconcileWork(work,now.work,readSeq,true);
                rules = applyRules(rules,knownRules,knownCoveredRules,readSeq,true);
            }
            if (found) {
                const incomingFoundWork = sameFound ? {...now.work,...now.foundWork} : now.work;
                const incomingFoundRules: Record<string,boolean> = {...now.rules};
                if (sameFound) {
                    for (const id of now.foundCoveredRules) delete incomingFoundRules[id];
                    Object.assign(incomingFoundRules,now.foundRules);
                }
                const coveredFoundRules = sameFound ? [...now.coveredRules,...now.foundCoveredRules] : now.coveredRules;
                found = {
                    ...found,
                    entries:found.entries.map(e => freshMap.get(e.id) ?? e),
                    work:reconcileWork(found.work,incomingFoundWork,readSeq),
                    rules:applyRules(found.rules,incomingFoundRules,coveredFoundRules,readSeq),
                };
            }
            names = new Map(now.projects);
            for (const e of [...known,...found?.entries ?? []]) if (e.kind !== "user" || e.reach !== "unsure") sending.delete(e.id);
            // It stands farther up than the page reads.
            for (const [id,{arrived}] of sending) if (arrived) sending.delete(id);
            save();
            syncSubmit();
            draw();
        }});

    const acts: Acts = {
        written:{...written,set(id,value) { if (!composingIds.has(id) && !syncingDraft) written.set(id,value); }},
        next(step) { const project = reader.value()?.status.session?.project; return nextButton(app,step,project ? {project} : undefined); },
        open:({project,session}) => app.select({project,session}),
        again:entry => say(entry.id,entry.text,false),
        answer:(question,answer) => act("답 보내기",async send => { await send("assistantAnswer",{question,answer}); answered(question,answer); }),
        decide:(offer,accept,text) => act("답 보내기",async send => {
            const edited = accept && text ? text : undefined;
            await send("assistantOffer",{offer,accept,...(edited ? {text:edited} : {})});
            answered(offer,accept ? "yes" : "no",edited);
        }),
        automation:rule => { app.open("automation",{automation:rule}); },
        resume:() => act("계속하기",send => send("assistantResume")),
        terminal() { const s = reader.value()?.status; if (s?.session && s.state !== "off") app.select(s.session); },
    };
    /** Only the newest page is read again. What was found or loaded before it learns the answer here. */
    function answered(id: string, answer: string, text?: string) {
        const told = (entries: Entry[]) => entries.map(e => {
            if (e.id !== id || e.kind !== "question" && e.kind !== "offer") return e;
            const wantsReach = e.kind === "question" || answer === "yes";
            const reach = wantsReach ? (e.reach === "handed" || e.reach === "read" ? e.reach : "waiting") : undefined;
            const next = {...e,answer,...(text !== undefined && e.answer === undefined ? {text} : {}),reach} as Entry;
            remembered.set(id,next);
            return next;
        });
        composingIds.delete(id);
        deferredWritten.delete(id);
        written.forget(id);
        // What waited while the user was away waits no more.
        if (came) came = {...came,text:""};
        entryFreshAt.set(id,++freshSeq);
        known = told(known);
        if (found) found = {...found,entries:told(found.entries)};
    }
    async function act(about: string, run: (send: Send) => Promise<unknown>) {
        if (busy) return;
        busy = true;
        draw();
        try { await app.change({about:"메인 에이전트 " + about,done:() => undefined,run:send => reader.during(() => run(send))}); }
        catch (error) { if (!disposed) app.failed(error,{about:"‘" + about + "’:",check:reader.refresh}); }
        finally { busy = false; if (!disposed) draw(); }
    }
    const draftValue = () => pendingDraft ? joinTexts(pendingDraft,field.value) : field.value;
    /** What is typed or on its way outlives the page. */
    function save() {
        if (disposed) return;
        const own = [...sending].filter(([,s]) => !s.arrived).map(([id,{text,at,failed}]) => ({id,text,at,failed}));
        const current = draftValue();
        keep("assistant",current.trim() || own.length ? {draft:current,own} : undefined);
    }
    function prependField(draft: string) {
        const prev = field.value, next = joinTexts(draft,prev);
        if (prev === next) return;
        const focused = document.activeElement === field;
        const start = focused ? field.selectionStart : null, end = focused ? field.selectionEnd : null, dir = focused ? field.selectionDirection : undefined;
        const delta = prev && next.endsWith(prev) ? next.length - prev.length : undefined;
        field.value = next;
        if (focused && typeof field.setSelectionRange === "function") {
            if (delta !== undefined && start !== null && end !== null) field.setSelectionRange(start + delta,end + delta,dir ?? undefined);
            else field.setSelectionRange(next.length,next.length);
        }
    }
    function takeLeft() {
        const left = take("assistant");
        if (!left.length) return false;
        for (const value of left) {
            const {draft = "",own = []} = (value ?? {}) as {draft?: string; own?: {id: string; text: string; at: number; failed?: string}[]};
            if (draft.trim()) {
                if (composing) pendingDraft = joinTexts(draft,pendingDraft);
                else prependField(draft);
            }
            for (const {id,...rest} of own) {
                if (sending.has(id) || known.some(e => e.id === id) || found?.entries.some(e => e.id === id)) continue;
                sending.set(id,{...rest,failed:rest.failed ?? "CCC가 닫혀 보내지 못했습니다."});
            }
        }
        changed();
        return true;
    }
    function syncSubmit() {
        const text = draftValue().trim();
        const why = tooLong(text,8192);
        const notReady = reader.value() ? "" : readFailed ? "대화 상태를 불러오지 못했습니다. 다시 읽은 뒤 보내세요." : "대화 상태를 불러오는 중입니다.";
        setButton(submit,{blocked:why || (!text ? "부탁할 일을 입력하세요." : notReady)});
        setText(over,why);
        over.hidden = !why;
    }
    function changed() { save(); syncSubmit(); }
    async function write() {
        const text = draftValue().trim();
        if (writing || disposed || !text) return;
        if (submit.getAttribute("aria-disabled") === "true") { submit.click(); return; }
        if (!reader.value()) return;
        writing = true;
        try {
            if (!reader.value()!.agreed && !agreedLocal) {
                if (!await app.confirm({title:"메인 에이전트를 시작할까요?",action:"시작",signal:closed.signal,
                    text:"이 컴퓨터에 로그인된 Claude Code가 답합니다. 부탁한 일을 하려고 세션을 스스로 열고 메시지를 보내며, 그만큼 Claude 사용량을 씁니다.\n"
                        + "파일을 직접 고치거나 명령을 실행하지는 않습니다. 그 일은 맡은 세션이 각 프로젝트의 설정대로 합니다."})) return;
                agreedLocal = true;
            }
            if (disposed) return;
            // What was typed meanwhile stays.
            if (draftValue().trim() === text) { pendingDraft = ""; field.value = ""; }
            changed();
            find(false);
            if (behind) aside?.open();
            if (came) came = {text:""};
        } finally { writing = false; }
        await say(crypto.randomUUID(),text);
    }
    /** The same ID is the same message, so sending it again never makes two of it. */
    async function say(id: string, text: string, toEnd = true) {
        const startedAt = sending.get(id)?.at ?? Date.now();
        sending.set(id,{text,at:startedAt});
        save();
        draw(toEnd);
        try {
            await app.change({about:"메인 에이전트에게 보낸 메시지",done:() => undefined,run:send => reader.during(async () => {
                if (!reader.value()?.agreed) await send("assistantAgree");
                await send("assistantSay",{id,text});
                const markSent = (entries: Entry[]) => entries.map(e => {
                    if (e.id !== id || e.kind !== "user" || e.reach !== "unsure") return e;
                    const next = {...e,reach:"waiting" as const};
                    remembered.set(id,next);
                    return next;
                });
                entryFreshAt.set(id,++freshSeq);
                known = markSent(known);
                if (found) found = {...found,entries:markSent(found.entries)};
                const existed = known.some(e => e.id === id) || !!found?.entries.some(e => e.id === id);
                if (existed) sending.delete(id);
                else {
                    const own = sending.get(id);
                    if (own) own.arrived = true;
                }
                save();
            })});
            if (!disposed) draw();
        } catch (error) {
            // It is said at the message itself.
            const shown = explain(error);
            const failed = error instanceof RequestError && error.code === "aborted" ? "보내지 않았습니다."
                : shown?.kind === "unsure" ? "전달됐는지 확인하지 못했습니다. 다시 보내도 두 번 전달되지 않습니다."
                : "보내지 못했습니다. " + (shown ? explainLine(shown) : "연결 상태를 확인한 뒤 다시 보내세요.");
            if (sending.has(id)) sending.set(id,{text,at:startedAt,failed,...(shown?.next ? {next:shown.next} : {})});
            if (disposed) return;
            save();
            draw();
        }
    }
    async function loadOlder() {
        if (loading || disposed || !more || !known.length || !visible) return;
        loading = true;
        setButton(older,{busy:true});
        olderAbort?.abort();
        const ac = olderAbort = new AbortController();
        try {
            const startedAt = ++freshSeq;
            const first = known[0].id, page = await app.request<Page>("assistantRead",{before:first},ac.signal);
            if (disposed || ac.signal.aborted || !visible || known[0]?.id !== first) return;
            const prevFound = new Map(found?.entries.map(e => [e.id,e]) ?? []);
            let stale = false;
            const entries = page.entries.map(e => {
                const prev = prevFound.get(e.id) ?? remembered.get(e.id);
                if (!prev && startedAt < (entryFreshAt.get(e.id) ?? 0)) stale = true;
                return reconcileEntry(prev,e,startedAt);
            });
            const knownWork = new Set(known.flatMap(e => e.kind === "work" || e.kind === "report" ? [e.session] : []));
            const knownRules = new Set(known.flatMap(e => e.kind === "automation" ? [e.rule] : []));
            const olderWork = Object.fromEntries(Object.entries(page.work).filter(([id]) => !knownWork.has(id)));
            const olderRules = Object.fromEntries(Object.entries(page.rules).filter(([id]) => !knownRules.has(id)));
            const olderCoveredRules = page.entries.flatMap(e => e.kind === "automation" && !knownRules.has(e.rule) ? [e.rule] : []);
            known = [...entries,...known];
            let dropped = false;
            for (const e of entries) if (e.kind !== "user" || e.reach !== "unsure") dropped = sending.delete(e.id) || dropped;
            if (dropped) save();
            work = reconcileWork(work,olderWork,startedAt);
            rules = applyRules(rules,olderRules,olderCoveredRules,startedAt);
            more = page.more;
            keepScroll = true;
            draw();
            if (stale) void reader.refresh();
        } catch (error) { if (!disposed && !ac.signal.aborted) app.failed(error); }
        finally {
            if (olderAbort === ac) {
                olderAbort = undefined;
                loading = false;
                if (!disposed) setButton(older,{busy:false});
            }
        }
    }
    function find(open: boolean) {
        if (search.hidden !== open) return;
        const hadFound = !!found;
        cancelSearch();
        search.hidden = !open;
        found = undefined;
        foundQuery = "";
        searchScroll = undefined;
        if (!open && hadFound) {
            composingIds.clear();
            deferredWritten.clear();
        }
        words.value = "";
        finder.setAttribute("aria-expanded",String(open));
        draw(!open);
        if (open) words.focus();
    }
    async function look() {
        clearTimeout(typed);
        typed = undefined;
        searchDirty = false;
        const seq = ++searchSeq;
        searchAbort?.abort();
        searchAbort = undefined;
        if (disposed || !visible || behind || search.hidden) return;
        const wanted = searchQuery();
        if (!wanted) {
            found = undefined;
            foundQuery = "";
            searchScroll = "end";
            draw();
            return;
        }
        const startedAt = ++freshSeq;
        const ac = searchAbort = new AbortController();
        try {
            const page = await app.request<Page>("assistantSearch",{words:wanted},ac.signal);
            if (disposed || !visible || behind || seq !== searchSeq || ac.signal.aborted || searchQuery() !== wanted || search.hidden) return;
            const existing = new Map([...(found?.entries ?? []),...known].map(e => [e.id,e]));
            const entries = page.entries.map(e => reconcileEntry(existing.get(e.id) ?? remembered.get(e.id),e,startedAt));
            const reconciled = new Map(entries.map(e => [e.id,e]));
            known = known.map(e => reconciled.get(e.id) ?? e);
            let dropped = false;
            for (const e of entries) if (e.kind !== "user" || e.reach !== "unsure") dropped = sending.delete(e.id) || dropped;
            if (dropped) save();
            const pageCoveredRules = page.entries.flatMap(e => e.kind === "automation" ? [e.rule] : []);
            work = reconcileWork(work,page.work,startedAt);
            rules = applyRules(rules,page.rules,pageCoveredRules,startedAt);
            const foundWork: Record<string,Going> = {};
            for (const id of Object.keys(page.work)) if (id in work) foundWork[id] = work[id];
            for (const e of entries) if ((e.kind === "work" || e.kind === "report") && e.session in work) foundWork[e.session] = work[e.session];
            const foundRules: Record<string,boolean> = {};
            for (const id of Object.keys(page.rules)) if (id in rules) foundRules[id] = rules[id];
            for (const e of entries) if (e.kind === "automation" && e.rule in rules) foundRules[e.rule] = rules[e.rule];
            found = {...page,entries,work:foundWork,rules:foundRules};
            foundQuery = wanted;
            searchScroll = "top";
            draw();
        } catch (error) {
            if (disposed || !visible || behind || seq !== searchSeq || ac.signal.aborted || searchQuery() !== wanted || search.hidden) return;
            app.failed(error);
        } finally {
            if (searchAbort === ac) searchAbort = undefined;
        }
    }
    const isAtEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    function around(entry: Entry, isLast: boolean, going = work, on = rules): Around {
        const place = entry.kind === "work" || entry.kind === "report" ? entry : undefined, sent = sending.get(entry.id);
        const nowStatus = reader.value()?.status, canTerminal = Boolean(nowStatus?.session && nowStatus.state !== "off");
        // Which CLI it is and its number are of no use here.
        const name = place && (app.sessionName?.(place.project,place.session)?.replace(numbered,"") ?? known.flatMap(e => e.kind === "work" && e.session === place.session ? [clipText(e.text.split("\n")[0],80)] : [])[0]);
        // What is typed in a question or an offer stays while other entries come.
        return {isLast:(isLast || entry.id === reader.value()?.status.notice) && !isAsked(entry) && entry.kind !== "offer",busy:busy && entry.kind !== "user" && !isAsked(entry),...(entry.kind === "system" ? {canTerminal} : {}),...(entry.kind === "automation" ? {on:on[entry.rule]} : {}),...(sent ? {sending:sent.failed === undefined ? "now" : {failed:sent.failed,...(sent.next ? {next:sent.next} : {})}} : {}),...(place ? {name,project:names.get(place.project),going:going[place.session]} : {})};
    }
    /** What did not change stays in place, with the focus and with what was typed there. `toEnd`: the user did something at the end. */
    function draw(toEnd = false) {
        if (disposed) return;
        if (!visible) { needDraw = true; pendingToEnd ||= toEnd; return; }
        const now = reader.value();
        // A card that is made anew under a press never gets its click.
        if (!now || pressed() && !toEnd) return;
        const scrollToEnd = toEnd || pendingToEnd;
        needDraw = false;
        pendingToEnd = false;
        const active = document.activeElement, hadInLog = !!active && log.contains(active);
        const keep = !scrollToEnd && keepScroll;
        keepScroll = false;
        const state = now.status.state, line = statusText({...now,entries:known});
        setText(status,line);
        unlock.hidden = state !== "setup";
        stop.hidden = state !== "thinking";
        setButton(stop,{busy});
        terminal.hidden = !now.status.session || state === "off";
        const all: Entry[] = [...known,...[...sending].filter(([id]) => !known.some(e => e.id === id)).map(([id,{text,at}]): Entry => ({id,at,kind:"user",text,reach:"waiting"}))];
        begin.hidden = !!all.length;
        // With something said it is a conversation that fills the height, and before that one large question.
        root.toggleAttribute("data-talk",!!all.length);
        setText(title,all.length ? "메인 에이전트" : "무엇을 도와드릴까요?");
        finder.hidden = !all.length;
        talk.toggleAttribute("data-new",!!came?.text || state === "thinking");
        setText(missed,came?.text ?? "");
        missed.hidden = !came?.text;
        // The page changes above what the user reads when earlier entries come, so the same line stays where it is.
        const stick = scrollToEnd || !log.childElementCount || !keep && isAtEnd(), below = log.scrollHeight - log.scrollTop, grew = keep || !!all.length && !!told && all[0].id !== told;
        told = all[0]?.id ?? "";
        const wanted: HTMLElement[] = [], used = new Set<string>(), focused = active;
        const put = (id: string, key: string, make: () => HTMLElement, keepTyping = false) => {
            const prev = cards.get(id);
            if (prev?.key !== key) {
                // Keep an inline question/offer card intact while the user is working inside it.
                if (keepTyping && prev && focused && prev.element.contains(focused)) deferredCard = prev.element;
                else cards.set(id,{key,element:make()});
            }
            used.add(id);
            const {element} = cards.get(id)!;
            holdAsked(element,busy);
            wanted.push(element);
        };
        const mark = (id: string, text: string) => put(id,text,() => h("div",{class:"talk-mark"},text));
        if (found) {
            if (!found.entries.length) put("none","",() => h("p",{class:"ui-quiet"},"찾는 말이 없습니다."));
            for (const e of [...found.entries].reverse()) { const a = around(e,false,found.work,found.rules); put("found:" + e.id,JSON.stringify([e,a]),() => result(e,a,acts),isAsked(e)); }
        } else {
            if (more) wanted.push(older);
            let last = "";
            // Its report tells the same and more.
            const over = new Set(all.flatMap(e => e.kind === "report" && e.state !== "attention" ? [e.session] : []));
            const reported = (e: Entry) => e.kind === "work" && over.has(e.session) && work[e.session]?.state !== "doing" && work[e.session]?.state !== "attention";
            for (const [i,e] of all.entries()) {
                if (!reported(e)) {
                    const date = day(e.at);
                    if (date !== last) mark("day:" + e.id,date);
                    last = date;
                    const a = around(e,i === all.length - 1);
                    put(e.id,JSON.stringify([e,a]),() => drawEntry(e,a,acts),isAsked(e));
                }
                if (came?.seen === e.id && all.slice(i + 1).some(next => !reported(next))) mark("new","여기부터 새 소식");
            }
        }
        for (const id of cards.keys()) if (!used.has(id)) cards.delete(id);
        arrange(log,wanted);
        for (const [id,ta] of [...composingIds]) {
            if (!log.contains(ta)) {
                composingIds.delete(id);
                cardComposing.delete(ta);
                deferredWritten.delete(id);
            }
        }
        const hidControl = active === stop && stop.hidden
            || active === unlock && unlock.hidden
            || active === terminal && terminal.hidden
            || active === finder && finder.hidden
            || active === back && back.hidden
            || active === talk && talk.hidden
            || !!active && begin.contains(active) && begin.hidden;
        // The button that was pressed is gone with its question or state.
        if (hadInLog && (document.activeElement !== active || !log.contains(active)) || hidControl) {
            if (!behind && wanted.length) log.focus({preventScroll:true});
            else field.focus({preventScroll:true});
        }
        if (searchScroll) {
            log.scrollTop = searchScroll === "top" ? 0 : log.scrollHeight;
            searchScroll = undefined;
            if (!found) saw();
            return;
        }
        if (found) return;
        if (stick) log.scrollTop = log.scrollHeight;
        else if (grew) log.scrollTop = Math.max(0,log.scrollHeight - below);
        saw();
    }
    let reported = "";
    /** CCC keeps how far the user has read, for this page and every other one. Nobody has to know if that fails. */
    function saw() {
        const last = known.at(-1)?.id;
        if (disposed || !last || last === reported || found || behind || !visible || document.hidden || !isAtEnd()) return;
        reported = last;
        app.change({about:"메인 에이전트",done:() => undefined,run:send => send("assistantSeen",{entry:last})}).catch(() => { reported = ""; });
    }
    log.addEventListener("scroll",() => { if (log.scrollTop < 60 && !found && !isAtEnd()) void loadOlder(); saw(); },{passive:true});
    log.addEventListener("focusout",event => {
        if (!deferredCard || disposed) return;
        if (event.relatedTarget instanceof Node && deferredCard.contains(event.relatedTarget)) return;
        deferredCard = undefined;
        setTimeout(() => { if (!disposed) draw(); });
    });
    log.addEventListener("compositionstart",event => {
        if (!(event.target instanceof HTMLTextAreaElement)) return;
        const id = event.target.closest<HTMLElement>("[data-entry]")?.dataset.entry;
        if (!id) return;
        cardComposing.set(event.target,{id,base:written.known(id),initial:event.target.value});
        composingIds.set(id,event.target);
    });
    log.addEventListener("compositionend",event => {
        if (!(event.target instanceof HTMLTextAreaElement)) return;
        const info = cardComposing.get(event.target);
        if (!info) return;
        cardComposing.delete(event.target);
        if (composingIds.get(info.id) === event.target) composingIds.delete(info.id);
        const cur = [...known,...found?.entries ?? []].find(e => e.id === info.id);
        if (cur && !isAsked(cur)) { deferredWritten.delete(info.id); return; }
        const typed = event.target.value;
        const unchanged = info.base === undefined && typed === info.initial;
        if (deferredWritten.delete(info.id)) {
            if (unchanged) {
                const next = written.known(info.id) ?? info.initial;
                if (event.target.value !== next) event.target.value = next;
                syncInput(event.target);
            } else {
                const before = written.known(info.id) ?? "";
                const base = info.base ?? "";
                const arrived = base.trim() && before.endsWith("\n\n" + base)
                    ? before.slice(0,before.length - base.length - 2)
                    : before === base ? "" : before;
                const next = joinTexts(arrived,typed);
                written.set(info.id,next);
                if (event.target.value !== next) event.target.value = next;
                syncInput(event.target);
            }
        } else {
            if (!unchanged) written.set(info.id,typed);
            syncInput(event.target);
        }
    });
    field.addEventListener("compositionstart",() => { composing = true; });
    field.addEventListener("compositionend",() => {
        composing = false;
        if (!pendingDraft) return;
        const draft = pendingDraft;
        pendingDraft = "";
        prependField(draft);
        changed();
    });
    // While Korean is composed, Enter ends the composition and sends nothing.
    field.addEventListener("keydown",event => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        void write();
    });
    words.addEventListener("keydown",event => { if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) { event.stopPropagation(); find(false); finder.focus(); } });
    document.addEventListener("visibilitychange",saw);
    changed();
    /** `returns`: there is something to go back to. */
    function setAside(on: boolean, returns = false) {
        if (!aside || disposed) return;
        const active = document.activeElement;
        const inRoot = !!active && root.contains(active);
        const hiddenByAside = on && inRoot && !writeBox.contains(active)
            && !(problem.contains(active) && !!problem.querySelector(".ui-notice"));
        const hidBack = inRoot && active === back && (on || !returns);
        const hidTalk = inRoot && active === talk && !on;
        behind = on;
        root.toggleAttribute("data-aside",on);
        talk.hidden = !on;
        back.hidden = on || !returns;
        if (on) { pendingToEnd = false; cancelSearch(true); }
        else if (visible && !search.hidden && searchDirty) void look();
        draw(!on);
        const nowActive = document.activeElement;
        if ((hiddenByAside || hidBack || hidTalk) && (nowActive === active || nowActive === document.body || !nowActive)) {
            if (!on && log.childElementCount) log.focus({preventScroll:true});
            else field.focus({preventScroll:true});
        }
    }
    const off = onLeft(() => { if (!disposed && takeLeft()) draw(); });
    takeLeft();
    return {...reading.panel({
        setVisible(next) {
            visible = next;
            if (!next) {
                came = undefined;
                cancelSearch(true);
                olderAbort?.abort();
                olderAbort = undefined;
                loading = false;
                setButton(older,{busy:false});
            } else {
                if (needDraw) draw(pendingToEnd);
                if (!behind && !search.hidden && searchDirty) void look();
            }
        },
        dirty:() => !isSafe() && !!draftValue().trim() || written.written(id => ![...known,...found?.entries ?? []].some(e => e.id === id && !isAsked(e))) || !isSafe() && [...sending.values()].some(s => s.failed !== undefined),
        dispose() { disposed = true; visible = false; olderAbort?.abort(); olderAbort = undefined; cancelSearch(); closed.abort(); composingIds.clear(); deferredWritten.clear(); remembered.clear(); entryFreshAt.clear(); workFresh.clear(); ruleFresh.clear(); written.end(); off(); leave("assistant"); document.removeEventListener("visibilitychange",saw); root.replaceChildren(); },
    }),setAside};
}
