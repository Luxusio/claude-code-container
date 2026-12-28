import type { Ask } from "../../src/agent/application/asks.js";
import { button, setButton } from "../ui/atoms/button";
import { input } from "../ui/atoms/input";
import { h } from "../ui/element";
import { verbOf } from "./model";
import { bare } from "../ui/atoms/bare";

interface Acts { decide(allow: boolean, answers?: Record<string,string>): unknown; terminal(): void }
/** The argument that says most comes first, the longest last. What a tool gets is shown as it is, because the user decides about exactly this. */
function given(about: Record<string,string>) {
    const parts = Object.entries(about).filter(([name]) => name !== "description");
    return parts.map(([name,value]) => h("div",{class:"talk-arg"},parts.length > 1 && h("small",{},name),h("pre",{},value)));
}
/** CCC asks this itself, so no terminal shows it. */
function folderCard(ask: Ask, {decide}: Acts) {
    const {folder,description,access} = ask.about, reads = access === "read";
    return h("div",{class:"ui-group talk-ask",data:{ask:ask.id}},h("strong",{},"이 폴더를 열어 줄까요?"),!!description && h("p",{},description),h("pre",{class:"talk-folder"},folder),
        h("p",{class:"ui-quiet"},reads ? "AI가 이 폴더의 파일을 읽을 수 있게 됩니다. 고칠 수는 없습니다." : "AI가 이 폴더의 원본 파일을 읽고 고칠 수 있게 됩니다. 설정의 실행 환경에서 언제든 거둘 수 있습니다."),
        h("div",{class:"ui-row"},button(reads ? "읽기 허락" : "허락",() => decide(true),{kind:"main"}),!reads && button("읽기만 허락",() => decide(true,{access:"read"})),button("거절",() => decide(false))));
}
/** What the CLI wants to know. Its terminal shows the same, and the first answer counts. */
export function askCard(ask: Ask, acts: Acts) {
    if (ask.tool === "folder_request") return folderCard(ask,acts);
    const more = button("터미널에서 답하기",acts.terminal,{kind:"quiet"});
    if (!ask.choices) return h("div",{class:"ui-group talk-ask",data:{ask:ask.id}},h("strong",{},"허락할까요?"),h("p",{class:"ui-quiet"},[verbOf(ask.tool),ask.about.description].filter(Boolean).join(" · ")),...given(ask.about),
        h("div",{class:"ui-row"},button("허락",() => { acts.decide(true); },{kind:"main"}),button("거절",() => { acts.decide(false); }),more));
    const picked = new Map<string,Set<string>>(), own = new Map<string,HTMLInputElement>();
    const answers = () => Object.fromEntries(ask.choices!.map(c => [c.question,[...picked.get(c.question) ?? [],own.get(c.question)!.value.trim()].filter(Boolean).join(", ")]));
    const send = button("답하기",() => { if (send.getAttribute("aria-disabled") !== "true") acts.decide(true,answers()); },{kind:"main",blocked:"답을 고르거나 쓰세요."});
    const ready = () => { setButton(send,{blocked:Object.values(answers()).every(Boolean) ? "" : "답을 고르거나 쓰세요."}); };
    const parts = ask.choices.map(c => {
        const mine = new Set<string>(), field = input({label:c.question + " 직접 쓰기",placeholder:"직접 쓰기",max:4000,oninput() { if (!c.many && field.value.trim()) { mine.clear(); press(); } ready(); }});
        picked.set(c.question,mine);
        own.set(c.question,field);
        const options = c.options.map(o => bare({class:"talk-option",attrs:{"aria-pressed":"false"},data:{option:o.label},onclick() {
            if (mine.has(o.label)) mine.delete(o.label); else { if (!c.many) { mine.clear(); field.value = ""; } mine.add(o.label); }
            press();
            ready();
        }},h("span",{},o.label),!!o.description && h("small",{},o.description)));
        function press() { for (const one of options) one.setAttribute("aria-pressed",String(mine.has(one.dataset.option!))); }
        return h("div",{class:"talk-choice"},h("strong",{},c.question),c.many && h("small",{class:"ui-quiet"},"여러 개를 고를 수 있습니다"),...options,field);
    });
    return h("div",{class:"ui-group talk-ask",data:{ask:ask.id}},...parts,h("div",{class:"ui-row"},send,more));
}
