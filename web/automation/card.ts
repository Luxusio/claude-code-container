import { runtimes } from "../app/labels";
import { button, h, icon, toggle, type Child } from "../ui";
import { problemNotices, visualEditor } from "./editor";
import type { Catalog, Choices, Problem } from "./model";
import { placeText, taskChoice } from "./parts/task";
import { follow, setTask, taskOf, whenText } from "./simple";
import { edited, type Work } from "./work";

export interface CardPorts {
    catalog: Catalog;
    choices: Choices;
    projects: {id: string; name: string}[];
    title(type: string): string;
    /** Says why the start cannot work yet, for example without a connection. */
    lacks(): string | undefined;
    /** It has run before. */
    ran(): boolean;
    settings(): void;
    advanced(): void;
    history(): void;
    preview(): void;
    keep(w: Work): unknown;
    apply(w: Work): Promise<unknown>;
    attempt(w: Work): Promise<unknown>;
}
type Part = "when" | "what" | "after";

/** A rule with one job as three lines: when, what, and what happens afterwards. Each opens in its place. */
export function simpleView(w: Work, ports: CardPorts) {
    const card = h("div",{class:"auto-lines"}), foot = h("div",{class:"auto-foot"});
    let open: Part | undefined, form: {dispose(): void} | undefined, before = "";
    const d = w.draft, missing = "프로젝트를 고르세요";
    function what(): [string,string] {
        const task = taskOf(d,w.project), place = ports.projects.find(p => p.id === w.project)?.name;
        if (task.mapped) return ["이슈 개발 시작","이슈에 맞는 프로젝트 (연동 설정)"];
        const line = task.text.trim().split("\n")[0];
        return [(runtimes[task.tool] ?? task.tool) + ": " + (line || "할 일을 적으세요"),(place ?? missing) + " · " + placeText(task.environment)];
    }
    const texts: Record<Part,() => [string,string]> = {
        when() {
            const [text,detail] = whenText(d,ports.title), lacks = ports.lacks();
            return [text,lacks ?? (w.unclear ? "시작할 때를 문장에서 찾지 못했습니다. 눌러서 고르세요" : detail)];
        },
        what,
        after:() => d.notify ? ["알림으로 알려 주기","실패하거나 물어볼 것이 있을 때도 알립니다"] : ["기록에만 남기기","실패와 질문은 항상 알립니다"],
    };
    const names: Record<Part,string> = {when:"언제",what:"무엇을",after:"끝나면"};
    const own = (part: Part, p: Problem) => part === "what" ? !!p.step : part === "when" && !p.step;
    function fields(part: Part): Child[] {
        if (part === "after") return [toggle("끝나면 알리기",{checked:!!d.notify,onchange(on) { if (on) d.notify = true; else delete d.notify; }}),
            h("p",{class:"ui-quiet"},"실패와 질문은 항상 알립니다.")];
        if (part === "what") return [taskChoice(taskOf(d,w.project),{projects:ports.projects,issues:d.trigger.type === "issue.assigned",settings:ports.settings,
            changed(task) { w.project = task.mapped ? undefined : task.project; setTask(d,task); }})];
        const root = h("div");
        form = visualEditor(root,d,{catalog:ports.catalog,choices:ports.choices,problems:[],formats:w.formats,only:"trigger",
            changed() { w.unclear = undefined; follow(d,w.project); }});
        return [root];
    }
    /** One line is open at a time. Closing it keeps what was changed. */
    function turn(part: Part | undefined, focus?: Part) {
        const changed = open && before !== JSON.stringify([d,w.project]);
        open = part;
        before = JSON.stringify([d,w.project]);
        draw();
        if (focus) card.querySelector<HTMLElement>(`[data-part=${focus}] ${part ? ".auto-line-body :is(input,select,textarea,button)" : ".auto-line"}`)?.focus();
        if (changed) ports.keep(w);
    }
    function line(part: Part) {
        const [text,detail] = texts[part](), shown = open === part, problems = w.problems.filter(p => own(part,p));
        const head = h("button",{type:"button",class:"auto-line",attrs:{"aria-expanded":String(shown)},onclick:() => turn(shown ? undefined : part,part)},
            h("span",{class:"auto-line-name"},names[part]),!shown && h("span",{class:"auto-line-text"},h("strong",{},text),h("span",{class:"ui-quiet"},detail)),icon("closed"));
        return h("div",{data:{part}},head,shown && h("div",{class:"auto-line-body"},...fields(part),
            h("div",{class:"ui-actions"},button("확인",() => turn(undefined,part)))),...problemNotices(problems));
    }
    function draw() {
        form?.dispose();
        form = undefined;
        card.replaceChildren(line("when"),line("what"),line("after"));
        actions();
    }
    /** Follows every answer of the server. The lines stay, because somebody may be typing in them. */
    function actions() {
        const {rule} = w, on = !!rule?.enabled, changed = edited(w) || !!rule?.draft, {type} = d.trigger;
        const byHand = type === "manual" || type === "schedule";
        const lacking = () => taskOf(d,w.project).mapped || w.project ? "" : missing + ".";
        const state = JSON.stringify([on,changed,byHand,ports.ran(),lacking()]);
        if (foot.dataset.state === state) return;
        foot.dataset.state = state;
        const close = () => { if (open) turn(undefined); };
        // What is typed in an open line counts, so it is closed first.
        const press = (act: (w: Work) => Promise<unknown>) => () => { open = undefined; draw(); return act(w); };
        foot.replaceChildren(...[
            button("고급",() => { close(); ports.advanced(); },{kind:"quiet",icon:"closed"}),
            ports.ran() && button("실행 기록",ports.history,{kind:"quiet"}),
            h("div",{class:"auto-actions"},
                byHand ? button("한 번 실행해 보기",press(ports.attempt),{blocked:lacking()}) : button("미리보기",ports.preview),
                !on ? button("켜기",press(ports.apply),{kind:"main"}) : changed && button("변경 적용",press(ports.apply),{kind:"main"})),
        ].filter(n => !!n));
    }
    draw();
    return {
        root:h("div",{class:"auto-simple"},w.said && h("p",{class:"ui-quiet"},"“" + w.said + "”로 만들었습니다. 확인하고 켜세요."),card,foot),
        show(problems: Problem[]) {
            w.problems = problems;
            const wrong = problems.find(p => !p.warning);
            if (wrong && !open) open = wrong.step ? "what" : "when";
            draw();
        },
        follow:actions,
        /** For new values to choose from. */
        renew() { if (!open) draw(); },
        dispose() { form?.dispose(); },
    };
}
