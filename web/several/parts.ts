import { markdown } from "../assistant/markdown";
import { bare, button, checkbox, details, h, iconButton, input, tabs, type Child } from "../ui";
import { icon, toolIcon } from "../ui/atoms/icon";
import { lineOf, nameOf, type Merged, type Part, type Picks, type Question } from "./model";
import "./view.css";

/** The AIs that get the next words, above the place where the user writes. */
export function asker(tools: {tool: string; on: boolean; blocked?: string}[], {onchoose,onclose}: {onchoose(tool: string): void; onclose(): void}) {
    return h("div",{class:"several-ask",attrs:{role:"group","aria-label":"함께 물어볼 AI"}},h("span",{},"함께 물어볼 AI"),
        ...tools.map(({tool,on,blocked}) => bare({class:"several-pick",data:{tool},attrs:{"aria-pressed":String(on)},...(blocked ? {tip:blocked,disabled:true} : {}),onclick:() => { onchoose(tool); }},toolIcon(tool),nameOf(tool),on && icon("check"))),
        iconButton("close","함께 묻기 취소",onclose));
}
const marks = (tools: readonly string[]) => h("span",{class:"several-by"},...tools.map(tool => h("span",{},toolIcon(tool),nameOf(tool))));
const isStuck = (p: Part) => p.state === "needs" || p.state === "failed";
/** The question where it was asked: in the conversation. */
export function questionCard(question: Question, onopen: () => void) {
    const {title,parts,merged} = question;
    return bare({class:"several-card",data:{question:question.id},onclick:onopen},h("span",{class:"several-icons"},...parts.map(p => toolIcon(p.tool))),
        h("b",{class:"clip"},title),h("small",{class:!merged && parts.some(isStuck) ? "thread-waits" : ""},lineOf(question),icon("next")),!!merged && h("p",{},merged.advice));
}
export interface Acts {
    /** What the user can do about an AI that has no answer. */ next(part: Part): (HTMLElement | false | undefined)[];
    /** Compares once more after that did not work. */ onagain(): unknown;
    /** Goes on with one of them alone. */ onthread(part: Part): void;
    picks: Picks; onpick(): void;
    onview(view: View): void; onback(): void;
    /** Takes what was chosen into the main conversation. */ onsend(): unknown; oncopy(): unknown;
    write: HTMLElement;
}
export type View = "result" | "answers";
function column(part: Part, acts?: Acts) {
    const {tool,state,answer,note} = part;
    return h("section",{class:"several-column",ariaLabel:nameOf(tool),data:{tool,state}},h("header",{},toolIcon(tool),h("h3",{},nameOf(tool)),
        state === "working" ? h("small",{class:"clip"},note ?? "답을 쓰는 중") : state === "answered" ? acts && button("따로 대화하기",() => { acts.onthread(part); },{kind:"quiet"}) : h("small",{class:"thread-waits"},"답하지 못함")),
        answer ? h("div",{class:"talk-answer"},...markdown(answer)) : state === "working" ? h("div",{class:"several-stuck"},h("div",{class:"ui-skeleton",data:{shape:"text"},attrs:{"aria-hidden":"true"}},h("i"),h("i"),h("i")),acts && h("div",{class:"ui-row several-ways"},...acts.next(part)))
            : h("div",{class:"several-stuck"},h("p",{},note ?? ""),acts && h("div",{class:"ui-row several-ways"},...acts.next(part))));
}
/** One difference: the stances, one of them chosen, or the user's own words. */
function split({about,stances}: Merged["different"][number], at: number, {picks,onpick}: Acts) {
    const now = picks.stances.get(at), own = input({label:about + " 직접 쓰기",placeholder:"직접 쓰기",value:typeof now === "string" ? now : "",oninput() {
        if (own.value.trim()) picks.stances.set(at,own.value); else picks.stances.delete(at);
        press();
        onpick();
    }});
    const all = stances.map(({text,by,advised},i) => bare({class:"several-stance",onclick() { picks.stances.set(at,i); own.value = ""; press(); onpick(); }},
        h("span",{},text),h("span",{class:"several-foot"},marks(by),!!advised && h("small",{},"추천")),icon("check")));
    function press() { all.forEach((one,i) => { one.setAttribute("aria-pressed",String(picks.stances.get(at) === i)); }); }
    press();
    return h("div",{class:"several-split"},h("h4",{},about),h("div",{},...all),own);
}
function result(merged: Merged, acts: Acts) {
    const {advice,same,different,only,tool} = merged, {picks,onpick} = acts;
    const part = (title: Child, ...children: Child[]) => h("section",{},h("h3",{},title),...children);
    return h("div",{class:"several-result"},h("section",{},h("header",{},h("h3",{},"추천"),h("small",{},toolIcon(tool),nameOf(tool) + "가 정리")),h("p",{class:"several-advice"},advice)),
        different.length > 0 && part("의견이 다른 부분",...different.map((d,i) => split(d,i,acts))),
        only.length > 0 && part("한 AI만 언급한 점",h("ul",{},...only.map(({text,by},i) => { const box = checkbox(text,{checked:picks.only.has(i),onchange(on) { if (on) picks.only.add(i); else picks.only.delete(i); onpick(); }}); return h("li",{},box,marks([by])); }))),
        same.length > 0 && part("모두 같은 의견",h("ul",{class:"several-same"},...same.map(text => h("li",{},text)))));
}
/** Out of the way until the user opens it. */
function fold(name: string, title: string, content: Child) { const made = details(title,[content]); made.classList.add(name); return made; }
/** The whole question: what they agree on and where not, or their answers beside each other. */
export function questionView(question: Question, view: View, acts: Acts) {
    const {merged,merging,parts} = question, choice = tabs("보기",[{id:"result",label:"한눈에 비교"},{id:"answers",label:"답변 나란히 보기"}],{selected:view,onselect:id => { acts.onview(id as View); }});
    const says = question.unread ? "답을 비교해 정리하지 못했습니다." : merging ? "답을 비교하고 있습니다." : parts.some(isStuck) ? "답하지 못한 AI가 있어 비교를 기다립니다." : parts.length < 2 ? "비교할 답이 하나뿐입니다." : "모두 답하면 여기에 비교해 정리합니다.";
    const waits = h("div",{class:"several-waits"},h("p",{class:"ui-quiet",attrs:{role:"status"}},says),question.unread ? button("다시 정리하기",acts.onagain) : (parts.some(isStuck) || parts.length < 2) && button("답변 보기",() => { acts.onview("answers"); }));
    return h("section",{class:"several",data:{question:question.id}},h("header",{},iconButton("back","메인 대화로",acts.onback),h("h2",{class:"clip"},question.title),choice.root),
        h("div",{class:"several-body",data:{view}},view === "answers" && question.earlier?.length ? h("p",{class:"several-asked"},question.asked) : fold("several-text","내 질문",h("p",{},question.text)),
            view === "answers" ? h("div",{class:"several-made"},h("div",{class:"several-columns"},...parts.map(p => column(p,acts))),
                ...[...question.earlier ?? []].reverse().map(({text,parts}) => fold("several-before","앞 질문: " + text,h("div",{class:"several-columns"},...parts.map(p => column(p)))))) : merged ? result(merged,acts) : waits),
        h("footer",{},acts.write,...(merged && view === "result" ? [iconButton("copy","정리한 내용 복사",acts.oncopy),button("메인 대화로 보내기",acts.onsend,{kind:"main"})] : [])));
}
