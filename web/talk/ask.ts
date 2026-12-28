import type { Ask } from "../../src/agent/application/asks.js";
import { createDrafts } from "../app/drafts";
import { button, setButton } from "../ui/atoms/button";
import { input } from "../ui/atoms/input";
import { marked } from "../ui/atoms/marked";
import { h } from "../ui/element";
import { commands, verbOf } from "./model";
import { bare } from "../ui/atoms/bare";

/** `decide` tells whether the answer arrived. */
interface Acts { decide(allow: boolean, answers?: Record<string,string>): Promise<boolean>; terminal(): void }
/** By question. The card of a question is built anew whenever the user comes back to it. */
interface Written { picked: string[]; own: string }
const drafts = createDrafts<Map<string,Written>>({fresh:() => new Map(),written:all => [...all.values()].some(w => w.picked.length > 0 || !!w.own.trim()),join:(a,b) => new Map([...a,...b])});
/** The argument that says most comes first, the longest last. What a tool gets is shown as it is, because the user decides about exactly this. */
function given(about: Record<string,string>) {
    const parts = Object.entries(about).filter(([name]) => name !== "description");
    return parts.map(([name,value]) => h("div",{class:"talk-arg"},parts.length > 1 && h("small",{},name),h("pre",{},...marked(value))));
}
/** CCC asks this itself, so no terminal shows it. */
function folderCard(ask: Ask, {decide}: Acts) {
    const {folder,description,access} = ask.about, reads = access === "read";
    return h("div",{class:"ui-group talk-ask",data:{ask:ask.id}},h("div",{class:"talk-why"},h("strong",{},(folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder) + " 폴더를 열어 줄까요?"),!!description && h("p",{},description)),
        h("div",{class:"talk-why ui-quiet"},h("code",{},folder),h("p",{},reads ? "AI가 이 폴더의 파일을 읽을 수 있게 됩니다. 고칠 수는 없습니다." : "AI가 이 폴더의 원본 파일을 읽고 고칠 수 있게 됩니다. 설정의 실행 환경에서 언제든 거둘 수 있습니다.")),
        h("div",{class:"ui-row"},button(reads ? "읽기 허락" : "허락",() => decide(true),{kind:"main"}),!reads && button("읽기만 허락",() => decide(true,{access:"read"})),button("거절",() => decide(false))));
}
/** CCC asks this too: work for a thread outside of the container of the conversation. */
function threadCard(ask: Ask, {decide}: Acts) {
    const {thread,text} = ask.about, all: HTMLButtonElement[] = [];
    // The answer sends the work, so a second press must not reach the server meanwhile.
    const answer = async (...given: Parameters<Acts["decide"]>) => { for (const one of all) setButton(one,{busy:true}); if (!await decide(...given)) for (const one of all) setButton(one,{busy:false}); };
    all.push(button("이번만 허락",() => { void answer(true); },{kind:"main"}),button("이 대화에서 계속 허락",() => { void answer(true,{for:"always"}); }),button("거절",() => { void answer(false); }));
    return h("div",{class:"ui-group talk-ask",data:{ask:ask.id}},h("div",{class:"talk-why"},h("strong",{},"‘" + thread + "’ 스레드에 이 일을 맡길까요?"),
        h("p",{class:"ui-quiet"},"이 스레드는 컨테이너의 보호 없이 이 컴퓨터에서 바로 일합니다.")),h("div",{class:"talk-arg"},h("pre",{},...marked(text))),
        h("p",{class:"ui-quiet"},"계속 허락하면 이 대화의 AI가 다시 묻지 않고 이 컴퓨터에서 일을 시킬 수 있습니다. ⋯ > 메시지 > 만들기 권한에서 거둘 수 있습니다."),h("div",{class:"ui-row"},...all));
}
/** What the CLI wants to know. Its terminal shows the same, and the first answer counts. */
export function askCard(ask: Ask, acts: Acts) {
    if (ask.tool === "folder_request") return folderCard(ask,acts);
    if (ask.tool === "thread_message") return threadCard(ask,acts);
    const more = button("터미널에서 답하기",acts.terminal,{kind:"quiet"}), deciding: HTMLButtonElement[] = [];
    /** Only the first answer counts. The card stays locked until the session has gone on and the card goes away. */
    async function decide(allow: boolean, answers?: Record<string,string>) {
        for (const one of deciding) setButton(one,{busy:true});
        if (await acts.decide(allow,answers)) return drafts.forget(ask.id);
        for (const one of deciding) setButton(one,{busy:false});
    }
    if (!ask.choices) deciding.push(button("허락",() => { void decide(true); },{kind:"main"}),button("거절",() => { void decide(false); }));
    const runs = commands.test(ask.tool), about = [!runs && verbOf(ask.tool),!runs && ask.tool.startsWith("mcp__") && ask.tool,ask.about.description].filter(Boolean).join(" · ");
    if (!ask.choices) return h("div",{class:"ui-group talk-ask",data:{ask:ask.id}},h("div",{class:"talk-why"},h("strong",{},runs ? "이 명령을 실행할까요?" : "허락할까요?"),!!about && h("p",{class:"ui-quiet"},about)),...given(ask.about),
        ask.cut && h("p",{class:"ui-quiet"},"여기 보이는 것이 전부가 아닙니다. 전체 내용은 터미널에서 확인하세요."),
        h("div",{class:"ui-row"},...deciding,more));
    const kept = drafts.of(ask.id), picked = new Map<string,Set<string>>(), own = new Map<string,HTMLInputElement>();
    const answers = () => Object.fromEntries(ask.choices!.map(c => [c.question,[...picked.get(c.question) ?? [],own.get(c.question)!.value.trim()].filter(Boolean).join(", ")]));
    const send = button("답하기",() => { void decide(true,answers()); },{kind:"main",blocked:"답을 고르거나 쓰세요."});
    deciding.push(send);
    const keep = () => { for (const {question} of ask.choices!) kept.set(question,{picked:[...picked.get(question)!],own:own.get(question)!.value}); };
    const ready = () => { setButton(send,{blocked:Object.values(answers()).every(Boolean) ? "" : "답을 고르거나 쓰세요."}); };
    const parts = ask.choices.map(c => {
        const mine = new Set<string>(kept.get(c.question)?.picked), field = input({value:kept.get(c.question)?.own,label:c.question + " 직접 쓰기",placeholder:"직접 쓰기",max:4000,oninput() { if (!c.many && field.value.trim()) { mine.clear(); press(); } keep(); ready(); }});
        picked.set(c.question,mine);
        own.set(c.question,field);
        const options = c.options.map(o => bare({class:"talk-option",attrs:{"aria-pressed":"false"},data:{option:o.label},onclick() {
            if (mine.has(o.label)) mine.delete(o.label); else { if (!c.many) { mine.clear(); field.value = ""; } mine.add(o.label); }
            press();
            keep();
            ready();
        }},h("span",{},o.label),!!o.description && h("small",{},o.description)));
        function press() { for (const one of options) one.setAttribute("aria-pressed",String(mine.has(one.dataset.option!))); }
        press();
        return h("div",{class:"talk-choice"},h("strong",{},c.question),c.many && h("small",{class:"ui-quiet"},"여러 개를 고를 수 있습니다"),...options,field);
    });
    ready();
    return h("div",{class:"ui-group talk-ask",data:{ask:ask.id}},...parts,h("div",{class:"ui-row"},send,more));
}
