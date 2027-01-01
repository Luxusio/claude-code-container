import { repeatLimits } from "../../src/assistant/domain/repeat.js";
import { RequestError } from "../app/contract";
import type { Drafts } from "../app/drafts";
import { explain, type Next } from "../app/errors";
import { button, setButton } from "../ui/atoms/button";
import { textarea, unsendable } from "../ui/atoms/input";
import { time } from "../ui/atoms/time";
import { h, type Child } from "../ui/element";
import { details, row } from "../ui/molecules/layout";
import { markdown } from "./markdown";
import { goings, reasons, said, type Entry, type Going } from "./model";

/** What one entry needs besides itself. All of it is part of what is compared before it is drawn anew. */
export interface Around {
    /** Of the session that the entry is about, and of its project. */
    name?: string; project?: string; going?: Going;
    /** Written here, and the server has not confirmed it yet. */
    sending?: "now" | {failed: string; next?: Next};
    /** Only the newest one can still be acted on. */
    isLast: boolean;
    /** Of the automation that the entry is about. Undefined: it was deleted. */
    on?: boolean;
    busy: boolean;
    canTerminal?: boolean;
}
export interface Acts {
    open(place: {project: string; session: string}): void;
    again(entry: Entry & {kind: "user"}): unknown;
    answer(question: string, text: string): unknown;
    /** `text`: the wish, as the user left it. */
    decide(offer: string, accept: boolean, text?: string): unknown;
    automation(rule: string): void;
    resume(): unknown;
    terminal?(): void;
    /** What the user typed in a question or an offer, by its ID. The card is drawn anew, for example after a search. */
    written: Drafts<string>;
    /** Where the user can do something about a failure. */
    next(step: Next | undefined): Child;
}
const quiet = (...content: Child[]) => h("p",{class:"ui-quiet"},...content);
const reports = {done:"작업을 마쳤습니다",ended:"완료 보고 없이 끝났습니다"};

function own(entry: Entry & {kind: "user"}, {sending}: Around, acts: Acts) {
    const again = button("다시 보내기",() => acts.again(entry),{kind:"quiet"});
    const note = typeof sending === "object" ? [quiet(sending.failed),acts.next(sending.next),again] : sending ? [quiet("보내는 중")]
        : entry.reach === "unsure" ? [quiet("전달됐는지 확인하지 못했습니다."),again] : entry.reach === "waiting" ? [quiet("차례를 기다립니다")] : [];
    return h("div",{class:"talk-own"},h("div",{class:"talk-bubble"},entry.text),note.length > 0 && h("div",{class:"talk-note"},...note));
}
function work(entry: Entry & {kind: "work" | "report"}, {name = "세션",project,going}: Around, acts: Acts) {
    const open = () => acts.open(entry);
    if (entry.kind === "work") return row({title:name,tip:entry.text,open,data:{work:entry.session},...(going ? goings[going.state] && {tone:goings[going.state].tone,state:goings[going.state].label} : {}),
        detail:[entry.what === "started" ? "새로 맡김" : "이어서 맡김",project,going && said(going)].filter(Boolean).join(" · ")});
    const {label,tone} = goings[entry.state], text = entry.state === "attention" ? entry.why ? reasons[entry.why as keyof typeof reasons] ?? label : label : reports[entry.state];
    return h("div",{},row({title:name,tone,state:label,open,data:{report:entry.session},detail:[text,entry.text].filter(Boolean).join(" · "),...(entry.text ? {tip:entry.text} : {})}),
        !!entry.evidence?.length && details(`확인한 방법 ${entry.evidence.length}개`,[h("ul",{},...entry.evidence.map(e => h("li",{},e)))]));
}
/** What the user can write in stays while something else is sent, so its buttons are changed where they are. */
const sends = {sends:""};
const revealers = new WeakMap<HTMLTextAreaElement,(draft: string | undefined) => void>();
/** Reveals a collapsed question/offer editor in place when a cross-tab draft arrives on a focused card. */
export function revealAsked(field: HTMLTextAreaElement, draft: string | undefined) { revealers.get(field)?.(draft); }
export const isAsked = (entry: Entry) => (entry.kind === "question" || entry.kind === "offer") && entry.answer === undefined;
export function holdAsked(card: HTMLElement, busy: boolean) { for (const b of card.querySelectorAll<HTMLButtonElement>("[data-sends]")) setButton(b,{busy}); }
/** The answer of the user, which the agent may not have got. */
const lost = (entry: Entry & {kind: "question" | "offer"}, busy: boolean, send: () => unknown) => entry.reach === "unsure"
    && h("div",{class:"talk-note"},quiet("전달됐는지 확인하지 못했습니다."),button("다시 보내기",send,{kind:"quiet",busy,data:sends}));
function question(entry: Entry & {kind: "question"}, {busy}: Around, acts: Acts) {
    if (entry.answer !== undefined) return h("div",{class:"ui-group talk-ask"},h("strong",{},entry.text),quiet("내 결정: " + entry.answer),
        lost(entry,busy,() => acts.answer(entry.id,entry.answer!)));
    const [first,...rest] = entry.choices, choose = (choice: string) => () => acts.answer(entry.id,choice);
    const typed = acts.written.known(entry.id) ?? "", blocked = (value: string) => unsendable(value,8192,"답을 먼저 입력하세요.");
    const field = textarea({rows:1,label:"다른 답",placeholder:"답",value:typed,oninput(value) { acts.written.set(entry.id,value); setButton(send,{blocked:blocked(value)}); }});
    const send = button("답 보내기",() => acts.answer(entry.id,field.value.trim()),{busy,blocked:blocked(typed),data:sends});
    const free = h("div",{class:"talk-other",hidden:!!first && !typed},field,send);
    const reveal = (focus: boolean) => {
        const was = document.activeElement === other;
        free.hidden = false;
        other.hidden = true;
        if (focus) field.focus(); else if (was) field.focus({preventScroll:true});
    };
    const other = button("다르게",() => reveal(true));
    other.hidden = !free.hidden;
    revealers.set(field,draft => { if (draft) reveal(false); });
    return h("div",{class:"ui-group talk-ask",data:{question:entry.id}},h("strong",{},entry.text),
        // The agent names first what it recommends.
        !!first && h("div",{class:"ui-actions"},button(first,choose(first),{kind:"main",busy,data:sends}),...rest.map(c => button(c,choose(c),{busy,data:sends})),other),free);
}
function offer(entry: Entry & {kind: "offer"}, {busy}: Around, acts: Acts) {
    const {id,text,before,answer} = entry, earlier = details(`지난 부탁 ${before.length}개`,[h("ul",{class:"talk-before"},...before.map(b => h("li",{},time(b.at)," ",b.text)))]);
    if (answer) return h("div",{class:"ui-group talk-ask"},h("strong",{},answer === "yes" ? "자동화로 만들기로 했습니다" : "자동화로 만들지 않기로 했습니다"),
        quiet(answer === "yes" ? text : "이 일은 다시 권하지 않습니다."),lost(entry,busy,() => acts.decide(id,answer === "yes",text)));
    const typed = acts.written.known(id), blocked = (value: string) => unsendable(value,repeatLimits.wish,"자동으로 할 일을 입력하세요.");
    const wish = textarea({rows:2,max:repeatLimits.wish,label:"자동으로 할 일",value:typed ?? text,oninput(value) {
        if (acts.written.known(id) !== undefined || value !== text) acts.written.set(id,value);
        setButton(make,{blocked:blocked(value)});
    }});
    const make = button("자동화로 만들기",() => acts.decide(id,true,wish.value.trim()),{kind:"main",busy,blocked:blocked(typed ?? text),data:sends}), shown = h("p",{class:"talk-wish"},text);
    const reveal = (focus: boolean) => {
        const was = document.activeElement === edit;
        wish.hidden = false;
        shown.hidden = edit.hidden = true;
        if (focus) wish.focus(); else if (was) wish.focus({preventScroll:true});
    };
    const edit = button("고치기",() => reveal(true));
    wish.hidden = typed === undefined;
    shown.hidden = edit.hidden = !wish.hidden;
    revealers.set(wish,draft => { if (draft !== undefined) reveal(false); });
    return h("div",{class:"ui-group talk-ask",data:{offer:id}},h("strong",{},`비슷한 일을 ${before.length}번 부탁하셨습니다. 자동화로 만들어 둘까요?`),shown,wish,
        h("div",{class:"ui-actions"},make,edit,button("괜찮습니다",() => acts.decide(id,false),{busy,data:sends})),quiet("만들면 바로 켜지고, 언제든 끌 수 있습니다."),earlier);
}
function automation({rule,text}: Entry & {kind: "automation"}, {on}: Around, acts: Acts) {
    return row({title:text,data:{automation:rule},...(on === undefined ? {} : {open:() => acts.automation(rule),state:on ? "켜짐" : "꺼짐",tone:on ? "good" as const : "off" as const}),
        detail:on === undefined ? "삭제한 자동화" : on ? "자동화 켜짐 · 열어서 끄거나 되돌릴 수 있습니다" : "자동화 꺼짐 · 열어서 켤 수 있습니다"});
}
function system(entry: Entry & {kind: "system"}, {isLast,busy,canTerminal}: Around, acts: Acts) {
    const terminal = canTerminal && acts.terminal && button("터미널 열기",acts.terminal,{kind:"quiet"});
    const cause = entry.code ? explain(new RequestError(entry.code,"",undefined,{action:"assistantSay"})) : undefined;
    const [text,...actions]: [string,...Child[]] = entry.what === "stopped" ? ["멈췄습니다. 이미 맡긴 세션은 계속 일합니다."]
        : entry.what === "fresh" ? ["새로 연 Claude가 이 대화를 이어받았습니다."]
        : entry.what === "turns" ? ["혼자서 할 수 있는 만큼 진행했습니다. 계속할까요?",button("계속하기",acts.resume,{busy})]
        : [entry.code ? "시작하지 못했습니다. " + (cause?.text ?? "")
            : "Claude가 답하지 못했습니다. 로그인이 풀렸거나 사용량 한도에 도달했을 수 있습니다.",acts.next(cause?.next),button("다시 시도",acts.resume,{busy}),!entry.code && terminal];
    return h("div",{class:"talk-system"},quiet(text),...(isLast ? actions : []));
}
export function draw(entry: Entry, around: Around, acts: Acts): HTMLElement {
    const content = entry.kind === "user" ? own(entry,around,acts) : entry.kind === "answer" ? h("div",{class:"talk-answer"},...markdown(entry.text))
        : entry.kind === "question" ? question(entry,around,acts) : entry.kind === "offer" ? offer(entry,around,acts) : entry.kind === "automation" ? automation(entry,around,acts) : entry.kind === "system" ? system(entry,around,acts) : work(entry,around,acts);
    return h("article",{class:"talk-entry",data:{entry:entry.id,kind:entry.kind}},content);
}
/** Found by words: with the time, because what stands around it is missing. */
export const result = (entry: Entry, around: Around, acts: Acts) => h("div",{class:"talk-result"},time(entry.at),draw(entry,{...around,isLast:false},acts));
