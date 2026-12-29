import type { Place, Question as Kept } from "../../src/several/domain/index.js";
import { kindOf } from "../../src/failure/domain/index.js";
import { askable, roundOf } from "../../src/several/domain/index.js";
import { RequestError, type App, type Send } from "../app/contract";
import { explain } from "../app/errors";
import { createDrafts, createTexts, joinTexts } from "../app/drafts";
import { nextButton } from "../app/failure";
import { createReading } from "../app/reading";
import { page } from "../app/page";
import { startSession } from "../sessions/start";
import { button, h, iconButton, textarea } from "../ui";
import { advised, asWords, nameOf, picksIn, picksOut, shownOf, type Part, type Picks, type Question } from "./model";
import { questionCard, questionView, type View } from "./parts";
import "./words";

const refused = (code: string, text: string) => new RequestError(code,text,undefined,{kind:kindOf(code) ?? "defect",action:"several",original:text});
interface Acts {
    project(): string | undefined;
    /** The list has changed, or the view opened or closed. */ changed(): void;
    /** Says it in the main conversation. */ say(text: string): unknown;
    /** Shows the thread with this conversation. */ thread(id: string): Promise<unknown>;
}
/** Questions that the user asked several AIs at once: their cards in the main conversation, and the page of the open one. */
export function createSeveralAsk(app: App, acts: Acts) {
    const root = h("div",{class:"several-place",hidden:true}), failed = h("div",{hidden:true});
    let all: Kept[] = [], place: Place | undefined, open: string | undefined, view: View = "result", drawn = "";
    /** By question and round. What the user chose or wrote there stays while they look elsewhere, and for the next page. */
    const picks = createDrafts<Picks>({fresh:() => ({stances:new Map(),only:new Set()}),written:p => [...p.stances.values()].some(s => typeof s === "string"),join:(_,later) => later,
        moved:(_,to) => { if (to.startsWith(open + " ")) { drawn = ""; draw(); } },kept:{name:"several-picks",out:picksOut,in:picksIn}});
    const drafts = createTexts("several",(_,to) => { if (to === open) field.value = drafts.known(to) ?? ""; });
    const reading = createReading(app), read = reading.reader<string,{questions: Kept[]; place?: Place}>({of:acts.project,place:failed,waiting:"",read:(project,signal) => app.request("severalRead",{project},signal),
        draw(value) { all = value?.questions ?? []; place = value?.place; if (open !== undefined && value && !all.some(q => q.id === open)) open = undefined; acts.changed(); },
        events:["several.changed"],about:e => !e.project || e.project === acts.project()});
    const life = reading.panel({});
    const why = ({code,text}: {code: string; text: string}, tool: string) => {
        if (code === "no-answer") return nameOf(tool) + "가 답하지 못했습니다." + (text ? " " + nameOf(tool) + "가 알린 까닭: " + text : " 로그인이 풀렸거나 사용량을 다 썼을 수 있습니다.");
        return explain(refused(code,text))?.text ?? text;
    };
    const shown = (q: Kept) => shownOf(q,why);
    const change = async <T>(about: string, action: string, params: object): Promise<T | undefined> => {
        const of = {project:acts.project()!};
        try { return (await read.during(() => app.change({about,of,done:() => undefined,run:send => send<T>(action,{...of,...params})}))).value; }
        catch (error) { app.failed(error); return undefined; }
    };
    /** The program itself says there what it waits for, for example a sign-in. */
    async function inTerminal(q: Kept, {tool}: Part) {
        const project = page().store.project(acts.project());
        if (!project) return;
        const {environment,profile} = q.place, checkout = project.checkouts[0].id;
        try { const made = await startSession({project:project.id,checkout,environment,runtime:tool,...(environment === "docker" ? {profile} : {})} as Parameters<typeof startSession>[0])(); app.select({project:project.id,session:made.id}); }
        catch (error) { app.failed(error); }
    }
    function next(q: Kept, part: Part) {
        const {tool,failure,state} = part, of = {question:q.id,tool};
        const leave = button("빼고 계속",() => change("AI 빼기","severalLeave",of),{kind:"quiet",data:{action:"leave"}});
        const without = roundOf(q).parts.filter(p => !p.left).length > 1 && leave;
        if (state === "working") return [without];
        return [button("다시 묻기",() => change("다시 묻기","severalAgain",of),{data:{action:"again"}}),failure && ["no-answer","folder-untrusted"].includes(failure.code) && button("터미널에서 열기",() => inTerminal(q,part),{kind:"quiet"}),
            failure && nextButton(app,explain(refused(failure.code,failure.text))?.next,{project:acts.project()!}),without];
    }
    const field = textarea({rows:1,label:"함께 더 묻기",oninput() { if (open) if (field.value.trim()) drafts.set(open,field.value); else drafts.forget(open); }}), submit = iconButton("up","보내기",() => more());
    submit.classList.add("talk-send");
    field.addEventListener("keydown",event => {
        // While Korean is composed, Enter ends the composition and sends nothing.
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        void more();
    });
    const write = h("div",{class:"talk-write"},field,submit);
    async function more() {
        const question = open, text = field.value.trim();
        if (!question || !text) return;
        const of = {project:acts.project()!}, show = () => { if (open === question) field.value = drafts.known(question) ?? ""; };
        // What the user writes from now on is something new.
        drafts.forget(question);
        show();
        try {
            await read.during(() => app.change({about:"함께 더 묻기",of,done:() => undefined,run:send => send("severalMore",{...of,question,text})}));
            if (open === question) { view = "answers"; draw(); }
        } catch (error) {
            drafts.set(question,joinTexts(text,drafts.known(question) ?? ""));
            show();
            app.failed(error);
        }
    }
    function draw() {
        const q = all.find(q => q.id === open);
        root.hidden = !q;
        if (!q) { drawn = ""; return; }
        const question: Question = shown(q), key = JSON.stringify([question,view]);
        if (key === drawn) return;
        drawn = key;
        const at = q.id + " " + question.at, chosen = picks.known(at) ?? (question.merged ? advised(question.merged) : {stances:new Map(),only:new Set<number>()});
        const answers = question.parts.filter(p => p.state === "answered").length, isBusy = question.merging || question.parts.some(p => p.state === "working");
        field.disabled = submit.disabled = !!isBusy || !answers;
        field.placeholder = question.merging ? "답을 비교하는 중입니다" : isBusy ? "답을 기다리는 중입니다" : answers > 1 ? (["","","두","세"][answers] ?? answers) + " AI에게 더 묻기" : "더 묻기";
        const written = drafts.known(q.id) ?? "";
        if (field.value !== written) field.value = written;
        // What the user writes and where they read stay while an answer arrives.
        const isTyping = document.activeElement === field && !field.disabled, before = root.querySelector(".several-body"), top = before && root.dataset.shown === q.id + view ? before.scrollTop : 0;
        const wasOpen = root.querySelector<HTMLDetailsElement>(".several-text")?.open === true && root.dataset.shown?.startsWith(q.id);
        root.dataset.shown = q.id + view;
        root.replaceChildren(questionView(question,view,{picks:chosen,write,next:part => next(q,part),onpick() { picks.set(at,chosen); },
            onview(to) { view = to; draw(); },onback:close,
            onagain:() => change("비교 정리","severalCompare",{question:q.id}),
            async onthread({tool}) { const made = await change<{thread: string}>("따로 대화","severalOpen",{question:q.id,tool}); if (made) { await acts.thread(made.thread); close(); } },
            onsend() { const text = asWords(question,chosen); picks.forget(at); close(); void acts.say(text); },
            async oncopy() { try { await navigator.clipboard.writeText(asWords(question,chosen)); app.say("정리한 내용을 복사했습니다."); } catch { app.say("복사하지 못했습니다. 브라우저에서 클립보드 사용을 허용하세요."); } }}));
        root.querySelector(".several-body")!.scrollTop = top;
        const text = root.querySelector<HTMLDetailsElement>(".several-text");
        if (wasOpen && text) text.open = true;
        if (isTyping) field.focus();
    }
    function show(id: string) { const q = all.find(q => q.id === id); if (!q) return; open = id; view = q.rounds.at(-1)!.merged ? "result" : "answers"; acts.changed(); root.querySelector<HTMLElement>("header button")?.focus(); }
    function close() { open = undefined; acts.changed(); }
    return {
        root,failed,askable,draw,
        /** Not on this computer. A container has its own ones. */
        lacks:(tool: string) => place?.environment === "local" && page().store.options().missing.includes(tool),
        isOpen:() => all.some(q => q.id === open),
        /** Stands in the conversation where it was asked. */
        asides:() => all.map(q => { const question = shown(q); return {id:q.id,at:q.rounds[0].at,key:JSON.stringify(question),build:() => h("div",{class:"several-made"},h("div",{class:"talk-own"},h("div",{class:"talk-bubble"},q.rounds[0].text)),questionCard(question,() => { show(q.id); }))}; }),
        ask:async (send: Send, project: string, question: string, text: string, tools: readonly string[], here: boolean) => { await send("severalAsk",{project,question,text,tools,...(here ? {here} : {})}); await read.refresh(); },
        moved() { open = undefined; all = []; reading.moved(); life.setScope({}); draw(); },
        dirty:() => drafts.written() || picks.written(),
        setVisible:(is: boolean) => { life.setVisible(is); },
        dispose() { drafts.end(); picks.end(); life.dispose(); },
    };
}
