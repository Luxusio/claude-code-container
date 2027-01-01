import { addWidget, updateWidget } from "../../src/dashboard/domain/index.js";
import { createIntent, createStep } from "../app/change";
import { RequestError, type App, type Panel, type Send } from "../app/contract";
import { wasTold } from "../app/errors";
import { failure } from "../app/failure";
import { page } from "../app/page";
import { createReading } from "../app/reading";
import { clipText } from "../app/text";
import { toolFor, type Tool } from "../app/tool";
import { skillName, type Skill } from "../automation/skills";
import { homes } from "../home/homes";
import { lasting } from "../home/lasting";
import { button, dialog, draftOf, field, h, loading, notice, restFocus, row, select, setButton, textarea } from "../ui";
import { closeSelect } from "../ui/molecules/select";
import { mark } from "../ui/element";
import { hideTipIf } from "../ui/atoms/tip";
import { leftFor, sendingNow } from "../ui/organisms/held";
import { editApplet, picture } from "./edit";
import { createSave, rememberApplet, widgetType, type Applet, type AppletDraft } from "./model";

/** An app that an agent is still designing. It has its place on 홈 already. */
export interface Making { project: string; session: string; text: string }
const examples = ["이번 주에 한 일을 정리해 보고서로 써 줘","브랜치를 고르면 변경을 검토해 줘","오류 로그를 붙여 넣으면 원인을 찾아 줘"];

/** Puts an app at the end of 홈. */
export const place = (send: Send, settings: object) => homes().save(send,doc => {
    const next = addWidget(doc,widgetType,[6,3]);
    return updateWidget(next,next.widgets.at(-1)!.id,{settings});
});
const usual = () => toolFor(page().store.options());
/** Makes one app, however often the user has to press for it, and as it was written the last time. */
function creator() {
    const making = createIntent();
    let made: Applet | undefined, has = "", first = "", saving: ReturnType<typeof createSave> | undefined;
    return async (send: Send, draft: AppletDraft) => {
        const now = JSON.stringify(draft);
        if (!made) {
            // The server may have it from an attempt whose answer was lost. Then it answers with that one.
            if (!making.open()) first = now;
            const created = await making.run("",requestId => send<Omit<Applet,"enabled"> & {enabled?: boolean}>("appletCreate",{requestId,draft}));
            made = {...draft,...created,enabled:created.enabled ?? true};
            has = first;
            saving = createSave(made);
        }
        if (has !== now) {
            const updated = await saving!(send,draft);
            const {action:_oldAction,...base} = made;
            made = {...base,...draft,...updated,enabled:updated.enabled ?? made.enabled};
            has = now;
        }
        rememberApplet(made);
        return made.id;
    };
}
/** The skill as an app. What it takes is only known by the hint of its author, so there is one input for all of it. */
export const fromSkill = ({plugin,skill,command,hint}: Skill, project: string, runtime: Tool = "claude"): AppletDraft => ({name:clipText(command,60),icon:"spark",project,runtime,work:{skill:{plugin,skill}},
    inputs:[{name:"입력",kind:"long",optional:true,bare:true,...(hint ? {hint} : {})}]});
export async function addFromSkill(app: App, skill: Skill, project: string, signal?: AbortSignal): Promise<boolean> {
    const create = creator();
    return editApplet(app,fromSkill(skill,project,usual()),{title:"홈에 앱 추가",about:project + " " + skill.plugin + " " + skill.skill,action:"홈에 추가",signal,save:draft => app.change({about:"앱 ‘" + draft.name + "’",shown:() => !signal?.aborted,done:() => "홈에 추가했습니다.",
        async run(send) { await place(send,{applet:await create(send,draft)}); }})});
}

/** Asks what the app should do. One sentence is enough, and a skill that exists needs none. True if something was added. */
export async function makeApplet(app: App, first = "", signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    let projects: {id: string; name: string; loose?: true}[];
    // A folder that CCC made for one conversation goes with it, so an app could not stay there.
    try { projects = (await app.request("projectList",{},signal)).projects.filter(p => !p.loose); } catch (error) { if (!signal?.aborted) app.failed(error); return false; }
    if (signal?.aborted) return false;
    if (!projects.length) { app.say("먼저 왼쪽에서 프로젝트를 만드세요. 앱은 프로젝트 안에서 일합니다."); return false; }
    let added = false;
    const begin = createStep<{session: string}>();
    const chosen = await dialog<{skill: Skill; project: string}>("앱 만들기",close => {
        const problem = h("div"), list = h("div",{class:"applet-skills"}), at = select(projects.map(p => ({value:p.id,label:p.name})),{value:homes().settings().projects?.[0] ?? projects[0].id,onchange:() => { if (!submitting) void skills(); }});
        const go = button("만들기",undefined,{kind:"main",submit:true});
        let submitting = false;
        const isOpen = () => !!go.closest("dialog")?.open;
        const cancel = button("취소",() => { if (!submitting) close(); });
        const words = textarea({rows:3,max:4000,value:first,label:"어떤 앱을 만들까요?",placeholder:"AI에게 자주 부탁하는 일을 한 문장으로 적으세요.",oninput:() => { if (!submitting) check(); }});
        const check = () => setButton(go,{blocked:words.value.trim() ? "" : "먼저 한 문장으로 적으세요."});
        const samples = h("div",{class:"applet-examples"},...examples.map(e => button(e,() => { if (submitting) return; words.value = e; check(); words.focus(); })));
        const setSubmitting = (on: boolean) => {
            submitting = on;
            if (on) {
                const active = document.activeElement;
                const inSelect = active === at || Boolean((at.popoverTargetElement as HTMLElement | null)?.contains(active));
                closeSelect(at);
                if (samples.contains(active) || list.contains(active) || inSelect) go.focus({preventScroll:true});
            }
            setButton(go,{busy:on});
            setButton(cancel,{blocked:on ? sendingNow : ""});
            const box = go.closest("dialog");
            if (box) mark(box,"closedby",on ? "none" : undefined);
            if (!on && box) hideTipIf(box,sendingNow);
            words.readOnly = on;
            at.disabled = on;
            samples.inert = on;
            list.inert = on;
        };
        check();
        let skillsSeq = 0;
        async function skills() {
            const seq = ++skillsSeq, project = at.value;
            const active = document.activeElement, hadFocus = !!active && list.contains(active);
            list.replaceChildren(loading());
            if (hadFocus && !submitting && isOpen()) restFocus(list);
            const settleFocus = () => {
                if (submitting || !isOpen()) return;
                const now = document.activeElement;
                if (now === list || hadFocus && (!now || now === document.body)) {
                    const next = list.querySelector<HTMLElement>("button");
                    if (next) next.focus({preventScroll:true}); else words.focus({preventScroll:true});
                }
            };
            try {
                const {skills} = await app.request<{skills: Skill[]}>("pluginSkills",{project},signal), usable = skills.filter(s => s.callable);
                if (seq !== skillsSeq || at.value !== project || signal?.aborted) return;
                list.replaceChildren(...(usable.length ? [h("h3",{},"있는 스킬로 만들기"),...usable.map(s => row({title:skillName(s,skills),detail:s.description,stacked:true,data:{skill:s.plugin + ":" + s.skill},open:() => { if (!submitting && isOpen()) close({skill:s,project}); }}))] : []));
                settleFocus();
            } catch (error) {
                if (seq !== skillsSeq || at.value !== project || signal?.aborted) return;
                const shown = failure(app,error,{again:() => { if (!submitting && isOpen()) void skills(); }});
                list.replaceChildren(...(shown ? [shown] : []));
                settleFocus();
            }
        }
        void skills();
        return [h("form",{method:"dialog",class:"ui-stack",async onsubmit(event: SubmitEvent) {
            event.preventDefault();
            const text = words.value.trim(), project = at.value;
            if (!text || submitting || !isOpen()) return;
            setSubmitting(true);
            problem.replaceChildren();
            try {
                await app.change({about:"새 앱",shown:() => isOpen() && !signal?.aborted,done:() => "AI가 앱을 만들고 있습니다. 홈에서 볼 수 있습니다.",async run(send) {
                    const ask = {project,text,runtime:usual()}, made = await begin(ask,requestId => send("appletSetup",{...ask,requestId}));
                    await place(send,{making:{project,session:made.session,text}});
                }});
                added = true;
                setSubmitting(false);
                if (isOpen()) close();
            } catch (error) {
                if (!isOpen() || signal?.aborted) {
                    if (isOpen()) { setSubmitting(false); go.closest("dialog")?.close(leftFor); }
                    if (!(error instanceof RequestError && error.code === "trust-needed") && !wasTold(error)) app.failed(error);
                } else {
                    const shown = error instanceof RequestError && error.code === "trust-needed" ? undefined : failure(app,error);
                    if (shown) problem.append(shown);
                }
            } finally { setSubmitting(false); }
        }},words,samples,
        ...(projects.length > 1 ? [field("프로젝트",at).root] : []),problem,h("div",{class:"ui-actions end"},cancel,go)),list];
    },{wide:true,signal,draft:draftOf(first)});
    return chosen && !signal?.aborted ? addFromSkill(app,chosen.skill,chosen.project,signal) : added;
}

interface State { state?: "running" | "completed" | "failed" | "cancelled" | "unknown"; waiting?: boolean; answer?: string; reason?: string; draft?: AppletDraft }
/** The place of an app that is being designed. It then shows the app as it will be, and the user decides. */
export function mountMaking(root: HTMLElement, app: App, making: Making, {replace,remove}: {replace(send: Send, settings: object): Promise<void>; remove(): Promise<unknown> | void}): Panel {
    const reading = createReading(app), problem = h("div"), body = h("div",{class:"applet-making"}), {project,session,text} = making, create = creator();
    const key = (name: string) => "making:" + session + ":" + name;
    const see = () => button("세션 보기",() => app.select({project,session}),{kind:"quiet",data:{key:key("see")}});
    const heading = h("h2",{},"새 앱");
    const closed = new AbortController();
    let s: State | undefined, disposed = false, busy: "add" | "drop" | "edit" | "retry" | undefined;
    let foot: {add?: HTMLButtonElement; edit?: HTMLButtonElement; drop?: HTMLButtonElement; again?: HTMLButtonElement} = {};
    const setBusy = (next: typeof busy) => {
        busy = next;
        for (const [kind,control] of [["add",foot.add],["edit",foot.edit],["drop",foot.drop],["retry",foot.again]] as const) {
            if (control) setButton(control,{busy:busy === kind,blocked:busy && busy !== kind ? sendingNow : ""});
        }
    };
    const add = (draft: AppletDraft) => app.change({about:"앱 ‘" + draft.name + "’",shown:() => !disposed,done:() => "홈에 추가했습니다.",
        async run(send) { await replace(send,{applet:await create(send,draft)}); }});
    const runFoot = async (kind: NonNullable<typeof busy>, work: () => Promise<unknown>) => {
        if (busy || disposed) return;
        setBusy(kind);
        try { await work(); }
        finally { if (!disposed) setBusy(undefined); }
    };
    root.replaceChildren(h("header",{},heading),problem,body);
    const drawn = lasting(body,heading,() => {
        foot = {};
        if (!s) return body.replaceChildren();
        // The agent that designs it says nothing about who will do the work.
        const draft = s.draft && {...s.draft,runtime:usual()};
        if (draft) {
            foot.drop = button("버리기",() => runFoot("drop",async () => { await remove(); }),{kind:"quiet",data:{key:key("drop")}});
            foot.edit = button("고치기",() => runFoot("edit",() => editApplet(app,draft,{title:"홈에 앱 추가",about:session,action:"홈에 추가",open:true,signal:closed.signal,save:add})),{data:{key:key("edit")}});
            foot.add = button("홈에 추가",() => runFoot("add",async () => {
                try { await add(draft); }
                catch (error) { if (!disposed && !(error instanceof RequestError && error.code === "trust-needed")) app.failed(error); }
            }),{kind:"main",data:{key:key("add")}});
            body.replaceChildren(
                // An agent wrote it, and a press on the button will do it. So it comes first, where it is seen without scrolling.
                h("div",{class:"applet-work"},h("h3",{},"맡길 일"),h("p",{},"skill" in draft.work ? "실행하는 스킬: " + skillName(draft.work.skill) : draft.work.task)),picture(draft),
                h("div",{class:"applet-foot"},foot.drop,foot.edit,foot.add));
            setBusy(busy);
            return;
        }
        if (s.state === "running" || s.state === undefined) return body.replaceChildren(h("p",{class:"applet-said"},text),s.waiting ? notice({kind:"input",text:"AI가 확인을 기다립니다. 세션에서 답하면 이어서 만듭니다."}) : loading("AI가 앱을 만들고 있습니다"),
            h("div",{class:"applet-foot"},see()));
        foot.drop = button("지우기",() => runFoot("drop",async () => { await remove(); }),{kind:"quiet",data:{key:key("drop")}});
        foot.again = button("다시 만들기",() => runFoot("retry",async () => {
            if (await makeApplet(app,text,closed.signal) && !disposed) await remove();
        }),{data:{key:key("again")}});
        body.replaceChildren(notice({kind:"state",title:"앱을 만들지 않았습니다",text:s.answer ?? s.reason ?? "AI가 결과를 알리지 않고 끝났습니다."}),
            h("div",{class:"applet-foot"},see(),foot.drop,foot.again));
        setBusy(busy);
    });
    reading.reader<Making,State>({of:() => making,place:problem,events:["applet.changed","delegate.changed","session.ended","inbox.changed"],every:15000,
        read:(_of,signal) => app.request<State>("appletSetupState",{project,session},signal),
        draw(now) {
            s = now;
            if (now || body.isConnected) drawn.late(); else drawn.now();
        }});
    return reading.panel({dispose() { disposed = true; closed.abort(); root.replaceChildren(); }});
}
