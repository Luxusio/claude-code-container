import "../ui/tokens/work-tokens.css";
import "./applet.css";
import { problemOf, maximumInputs } from "../../src/applet/domain/index.js";
import { RequestError, type App } from "../app/contract";
import { failure } from "../app/failure";
import { skillName } from "../automation/skills";
import { button, checkbox, details, field, form, h, iconButton, input, restFocus, select, setButton, textarea } from "../ui";
import { icon } from "../ui/atoms/icon";
import { inputsOf } from "./inputs";
import { looks, type Applet, type AppletDraft, type AppletIcon, type AppletInput } from "./model";

const kinds = {text:"짧은 글",long:"긴 글",choice:"고르기"};
/** The app as it will stand on 홈. */
export function picture(draft: AppletDraft) {
    const {root} = inputsOf(draft.inputs);
    return h("div",{class:"applet-picture",inert:true},h("header",{},h("span",{class:"tile-icon",data:{tint:looks[draft.icon].tint}},icon(draft.icon)),h("strong",{},draft.name || "이름 없음")),
        root,h("div",{class:"applet-foot"},h("span"),button(draft.action || "실행",undefined,{kind:"main"})));
}
/** Shows an app before it is kept, and lets the user change it. `save` gets the result while the dialog is open. */
export function editApplet(app: App, given: AppletDraft, {title,about,action,open = false,signal,save}: {title: string; /** ID of the app or of what it is made from. */ about: string; action: string; /** Everything can be changed at once. */ open?: boolean; signal?: AbortSignal; save(draft: AppletDraft): Promise<unknown>}): Promise<boolean> {
    const draft: AppletDraft = structuredClone(given), shown = h("div"), list = h("div",{class:"ui-stack"}), heading = h("h3",{},"입력칸");
    const redraw = () => shown.replaceChildren(picture(draft));
    function put(key: "action", value: string) { if (value.trim()) draft[key] = value.trim(); else delete draft[key]; redraw(); }
    const more = button("입력칸 추가",() => {
        let n = draft.inputs.length + 1;
        while (draft.inputs.some(i => i.name === "입력 " + n)) n++;
        for (const i of draft.inputs) delete i.bare;
        draft.inputs.push({name:"입력 " + n,kind:"text"});
        drawInputs();
        if (more.hidden) restFocus(heading);
    },{kind:"quiet",icon:"plus"});
    function drawInputs() {
        list.replaceChildren(...draft.inputs.map((i,at) => {
            const labelFor = (suffix: string) => i.name ? i.name + " " + suffix : suffix;
            const choices = input({label:labelFor("고를 값"),placeholder:"쉼표로 나눠 적기",value:(i.choices ?? []).join(", "),oninput() { if (i.kind !== "choice") return; take(); redraw(); }});
            const take = () => { i.choices = choices.value.split(",").map(v => v.trim()).filter(Boolean); };
            choices.hidden = i.kind !== "choice";
            const kind = select(Object.entries(kinds).map(([value,label]) => ({value,label})),{value:i.kind,label:labelFor("종류"),onchange(value) {
                i.kind = value as AppletInput["kind"];
                if (i.kind === "choice") take(); else delete i.choices;
                choices.hidden = i.kind !== "choice";
                redraw();
            }});
            const removeBtn = iconButton("close",labelFor("빼기"),() => {
                draft.inputs.splice(at,1);
                drawInputs();
                restFocus(heading);
            });
            const optional = checkbox("비워 둘 수 있음",{checked:!!i.optional,onchange(on) { if (on) i.optional = true; else delete i.optional; redraw(); }});
            const optionalInput = optional.querySelector("input");
            const syncLabels = () => {
                choices.setAttribute("aria-label",labelFor("고를 값"));
                kind.setAttribute("aria-label",labelFor("종류"));
                setButton(removeBtn,{label:labelFor("빼기")});
                optionalInput?.setAttribute("aria-label",labelFor("비워 둘 수 있음"));
            };
            optionalInput?.setAttribute("aria-label",labelFor("비워 둘 수 있음"));
            return h("div",{class:"applet-edit"},input({label:"입력칸 이름",value:i.name,max:60,oninput(value) { i.name = value.trim(); syncLabels(); redraw(); }}),
                kind,removeBtn,h("div",{class:"applet-more"},choices,optional));
        }));
        more.hidden = draft.inputs.length >= maximumInputs;
        redraw();
    }
    drawInputs();
    const {work} = draft;
    const parts = [field("이름",input({value:draft.name,max:60,oninput(value) { draft.name = value.trim(); redraw(); }})).root,
        h("div",{class:"applet-pair"},field("아이콘",select(Object.entries(looks).map(([value,{title}]) => ({value,label:title})),{value:draft.icon,onchange(value) { draft.icon = value as AppletIcon; redraw(); }})).root,
            field("버튼",input({value:draft.action ?? "",max:20,placeholder:"실행",oninput:value => put("action",value)})).root,
            field("AI",select([{value:"claude",label:"Claude"},{value:"codex",label:"Codex"}],{value:draft.runtime,onchange(value) { draft.runtime = value as AppletDraft["runtime"]; }})).root),
        heading,list,more,
        "skill" in work ? h("p",{class:"ui-quiet"},"누르면 실행하는 스킬: " + skillName(work.skill)) : field("맡길 일",textarea({rows:7,max:16000,value:work.task,oninput(value) { work.task = value; }})).root];
    return form({title,about,action,signal,body:[shown,...(open ? parts : [details("고치기",parts)])],
        prepare() {
            const wrong = !draft.name ? "이름을 입력하세요." : draft.inputs.some(i => !i.name) ? "입력칸의 이름을 입력하세요." : "task" in work && !work.task.trim() ? "맡길 일을 입력하세요." : problemOf(draft);
            if (wrong) throw new RequestError("invalid",wrong,undefined,{kind:"input"});
        },
        submit:() => save(draft),
        failed:error => error instanceof RequestError && error.code === "trust-needed" ? undefined : failure(app,error)});
}
