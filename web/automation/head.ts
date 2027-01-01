import { badge, button, h, iconButton, input, menu, notice, restFocus, select, tabs, toggle, type Child, type NoticeKind, type NoticeStep } from "../ui";
import type { RuleDetail } from "./model";
import { placeName, placeOptions } from "./places";
import type { View, Work } from "./work";

const views = [{id:"blocks",label:"블록"},{id:"edit",label:"화면 편집"},{id:"code",label:"전체 코드"},{id:"preview",label:"미리보기"},{id:"runs",label:"실행 기록"}];

export interface HeadState { work?: Work; view: View; run?: string; importing: boolean; projects: {id: string; name: string}[]; trouble?: string }
export interface HeadPorts {
    /** What the tabs change. */
    panel: HTMLElement;
    now(): HeadState;
    back(): unknown;
    moved(w: Work): void;
    /** The name was changed and left. */
    renamed(w: Work): void;
    turnTo(next: View): void;
    runList(): void;
    save(w: Work): Promise<unknown>;
    apply(w: Work): Promise<unknown>;
    enable(w: Work, rule: RuleDetail, on: boolean): Promise<unknown>;
    start(w: Work, rule: RuleDetail): Promise<unknown>;
    share(w: Work): unknown;
    remove(w: Work, rule: RuleDetail): void;
}

/** Name, state and actions of what is open. */
export function workHead(ports: HeadPorts) {
    const root = h("header",{class:"auto-top",attrs:{role:"group"}}), names = h("div",{class:"auto-bar auto-names"}), controls = h("div",{class:"auto-controls"});
    const trouble = h("div",{attrs:{role:"status"}}), told = h("div"), state = h("div",{class:"auto-actions"}),
        /** What can be done with the blocks. Their view fills it. */ bar = h("div",{class:"auto-actions"});
    const back = () => {
        const made = button("← 자동화 목록",ports.back,{kind:"quiet",data:{key:"back"}});
        made.classList.add("auto-back");
        return made;
    };
    // The name of the only switch says whether it is on, so it changes with it.
    const nameOf = (e: Element) => e.getAttribute("role") === "switch" ? "switch" : e.getAttribute("aria-label") ?? e.closest("button,label")?.textContent;
    const naming = () => document.activeElement instanceof HTMLInputElement && names.contains(document.activeElement);
    /** Something to correct, beside the buttons that need it. */
    const tell = (message = "", next?: NoticeStep, kind: NoticeKind = "input") =>
        told.replaceChildren(...message ? [notice({kind,text:message},{next})] : []);
    const waiting = notice({kind:"state",text:"이 자동화의 앞선 요청이 끝난 뒤 다시 누르세요. 이번에 누른 것은 실행하지 않았습니다."});
    /** Follows the list, because the form itself is not drawn again while somebody works in it. */
    function drawTrouble() {
        const reason = ports.now().trouble, message = reason ? "이 자동화는 지금 스스로 시작하지 못합니다. " + reason : "";
        if (trouble.textContent !== message) trouble.replaceChildren(...message ? [notice({kind:"state",text:message})] : []);
    }

    /** Starts the applied version by hand. */
    function starting(w: Work, rule: RuleDetail, options: {value: string; label: string}[]): Child[] {
        if (rule.needsProject && w.startIn && !options.some(o => o.value === w.startIn)) w.startIn = undefined;
        let where: ReturnType<typeof select> | undefined;
        // Neither the rule nor a start by hand names a project, and a step needs one.
        const missing = () => {
            if (!rule.needsProject) return "";
            if (w.startIn && !ports.now().projects.some(p => p.id === w.startIn)) {
                w.startIn = undefined;
                if (where) where.value = "";
            }
            return !w.startIn ? "시작할 프로젝트를 선택하세요." : "";
        };
        const go = button("직접 시작",() => {
            const problem = missing();
            if (problem) { tell(problem); return undefined; }
            return ports.start(w,rule);
        });
        where = rule.needsProject ? select([{value:"",label:"시작할 프로젝트 선택"},...options],{label:"시작할 프로젝트",value:w.startIn ?? "",
            onchange(v) { w.startIn = v || undefined; tell(); }}) : undefined;
        return [where,go];
    }
    const clearPanel = () => {
        ports.panel.removeAttribute("role");
        ports.panel.removeAttribute("aria-labelledby");
    };
    function build(answer: boolean) {
        // What was told goes with the next thing that the user does, not with an answer.
        if (!answer) tell();
        const {work:w,view,run,importing,projects} = ports.now(), keepNames = answer && naming();
        // The keyboard rests here when the control in use is gone.
        root.ariaLabel = !w ? importing ? "자동화 가져오기" : "전체 실행 기록" : `자동화 ‘${w.name}’, ${w.rule?.enabled ? "켜짐" : "꺼짐"}`;
        if (!w) { clearPanel(); return root.replaceChildren(back(),h("h2",{},importing ? "자동화 가져오기" : "전체 실행 기록")); }
        const {rule} = w, options = projects.map(p => ({value:p.id,label:p.name}));
        if (!keepNames) {
            if (view === "runs") names.replaceChildren(h("h2",{},w.name),h("span",{class:"ui-quiet"},placeName(projects,w.project)));
            else {
                const name = input({label:"자동화 이름",value:w.name,max:200,oninput(v) { w.name = v; }});
                const place = select(placeOptions(projects,w.project),{label:"프로젝트",value:w.project ?? "",onchange(v) {
                    w.project = v || undefined;
                    ports.moved(w);
                }});
                name.addEventListener("change",() => ports.renamed(w));
                name.classList.toggle("auto-title",view === "blocks");
                names.replaceChildren(name,...view === "blocks" ? [state] : [place]);
            }
            root.replaceChildren(back(),names,controls);
        }
        const more = rule && iconButton("more","자동화 메뉴");
        if (more) menu(more,() => [{label:"공유하기",run:() => ports.share(w)},{label:"삭제",danger:true,run:() => ports.remove(w,rule)}]);
        const onOff = () => toggle(rule?.enabled ? "켜짐" : "꺼짐",{checked:!!rule?.enabled,onchange:on => ports.enable(w,rule!,on)});
        if (view === "blocks") {
            clearPanel();
            state.replaceChildren(...[rule?.enabled ? onOff() : badge("꺼짐"),bar,more].filter(n => !!n));
            controls.replaceChildren(told,trouble);
            return drawTrouble();
        }
        const version = !rule ? "저장하지 않음" : !rule.active ? "아직 적용하지 않았습니다."
            : `적용한 버전 ${rule.active}${rule.draft ? " · 적용 전 변경 있음" : ""}`;
        const actions: Child[] = rule?.enabled ? starting(w,rule,options) : [];
        // Among the runs nothing is edited, and the main button is the one that a run waits for.
        if (view !== "runs") actions.push(button("저장",() => ports.save(w)),button("적용하고 켜기",() => ports.apply(w),{kind:"main"}));
        const {root:shown} = tabs("자동화 보기",views,{selected:view,panel:ports.panel,onselect:id => ports.turnTo(id as View),
            onagain() { if (run) ports.runList(); }});
        controls.replaceChildren(h("div",{class:"auto-bar"},!!rule?.active && onOff(),
            h("span",{class:"ui-quiet"},version),h("div",{class:"auto-actions"},...actions,more)),told,trouble,shown);
        drawTrouble();
    }
    return {
        root,bar,tell,drawTrouble,
        /** Whether the user has to wait for an earlier request about the same rule. */
        wait(on: boolean) {
            if (on) told.replaceChildren(waiting);
            else waiting.remove();
        },
        /** The keyboard stays on the control that led to the new state. After an answer of the server (`answer`) the name is also left
         *  alone while somebody types it. */
        draw(answer = false) {
            const active = document.activeElement, focused = active && root.contains(active) ? nameOf(active) : undefined;
            build(answer);
            if (focused) {
                const next = [...root.querySelectorAll<HTMLElement>("button,input,select")].find(e => nameOf(e) === focused);
                if (next) next.focus();
                else {
                    const current = document.activeElement;
                    if (!current || !root.contains(current)) restFocus(root);
                }
            }
        },
    };
}
