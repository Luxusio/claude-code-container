import { testPlace, type Planned } from "../../../src/borrow/domain/index.js";
import { bare } from "../../ui/atoms/bare";
import { button } from "../../ui/atoms/button";
import { marked } from "../../ui/atoms/marked";
import { h, type Child } from "../../ui/element";
import "./card.css";

interface Ask { id: string; about: Record<string,string> }
interface Acts { decide(allow: boolean, answers?: Record<string,string>): Promise<boolean>; picture(card: string, index: number): Promise<string | undefined> }
/** Phones and browsers write them differently. */
const keys: Record<string,string> = {enter:"Enter 키",escape:"Esc 키",tab:"Tab 키",space:"스페이스 키",backspace:"지우기(Backspace) 키",delete:"Delete 키",back:"뒤로 가기 키",up:"위쪽 화살표 키",down:"아래쪽 화살표 키",left:"왼쪽 화살표 키",right:"오른쪽 화살표 키"};
const quoted = (name = "") => name ? "‘" + (name.length > 60 ? name.slice(0,60) + "…" : name) + "’" : "표시한 곳";
/** What a step does, in the order in which it is read. */
function wordsOf({do:action,name,text = ""}: Planned, isPhone: boolean): {line: string; typed?: string} {
    switch (action) {
        case "tap": return {line:quoted(name) + " 누르기"};
        case "type": return text ? {line:quoted(name) + "에 쓰기",typed:text} : {line:quoted(name) + " 비우기"};
        case "choose": return {line:quoted(name) + "에서 " + quoted(text) + " 고르기"};
        case "key": return {line:(name ? quoted(name) + "에서 " : "") + (keys[text.toLowerCase()] ?? text + " 키") + " 누르기"};
        case "scroll": return {line:text === "up" ? "위로 넘기기" : "아래로 넘기기"};
        case "back": return {line:isPhone ? "뒤로 가기" : "이전 페이지로 가기"};
        case "answer": return {line:(name ? "사이트가 묻는 " + quoted(name) + "에 " : "이어서 사이트가 확인을 물으면 ") + (text === "yes" ? "‘확인’" : "‘취소’") + " 누르기"};
    }
}
const hostOf = (address = "") => URL.canParse(address) ? new URL(address).host : address;
/** Whose words these are, because an agent can write anything. */
const said = (reason: string) => h("p",{},h("span",{class:"ui-quiet"},"AI의 설명: "),reason);
/** Nothing holds such an agent back, so the user has to know that before they agree. */
const local = (about: Ask["about"]) => !!about.local && h("p",{class:"borrow-local"},"CCC는 매번 묻지만, 이 AI는 이 컴퓨터에서 제한 없이 실행 중이라 묻지 않고 " + (about.device === "phone" ? "휴대폰을" : "브라우저를") + " 쓰는 것까지 막지는 못합니다. 믿고 맡기는 일에만 빌려주세요.");
const card = (ask: Ask, ...parts: Child[]) => h("div",{class:"ui-group talk-ask borrow-card",data:{ask:ask.id}},...parts);

const answers = (decide: Acts["decide"], once: string, always: string) => h("div",{class:"ui-row"},button(once,() => decide(true),{kind:"main"}),button(always,() => decide(true,{keep:"project"})),button("거절",() => decide(false)));
/** An agent asks for the phone: to try its own app there, or to see one of the user's. */
function phoneCard(ask: Ask, decide: Acts["decide"]) {
    const {browser,address,reason} = ask.about, isTest = address === testPlace;
    return card(ask,h("div",{class:"talk-why"},h("strong",{},isTest ? "내 휴대폰에 AI가 만든 앱을 설치해도 될까요?" : "내 휴대폰의 이 앱을 AI에게 보여 줄까요?"),said(reason)),
        h("div",{class:"talk-why ui-quiet"},!isTest && h("code",{},address),h("p",{},"‘" + browser + "’에서 " + (isTest ? "AI는 직접 설치한 앱만 봅니다. 그 앱 안에서는 매번 묻지 않고 버튼을 누르거나 글을 씁니다." : "AI가 내 계정으로 이 앱을 봅니다. 버튼을 누르거나 글을 쓰기 전에는 매번 묻습니다.") + " 알림과 다른 앱은 AI에게 보여 주지 않습니다."),local(ask.about)),
        answers(decide,isTest ? "이번만 허락" : "이번만 보여주기",isTest ? "이 프로젝트에는 항상 허락" : "이 프로젝트에는 항상 보여주기"));
}
/** An agent asks for something of the user: their phone, a signed-in browser, or a further site in it. */
export function lendCard(ask: Ask, {decide}: Acts) {
    if (ask.about.device === "phone") return phoneCard(ask,decide);
    const {browser,address,reason,more} = ask.about, host = hostOf(address), once = more === "page" ? "열기" : more ? "이번만 보여주기" : "이번만 빌려주기";
    // A page of a site that is open already: more of the same site is what comes next.
    const further = more === "page" ? button("이번에는 이 사이트의 다른 페이지도 열기",() => decide(true,{keep:"site"})) : button(more ? "이 프로젝트에는 항상 보여주기" : "이 프로젝트에는 항상 빌려주기",() => decide(true,{keep:"project"}));
    return card(ask,h("div",{class:"talk-why"},h("strong",{},more === "page" ? "AI가 이 페이지를 열어도 될까요?" : more === "part" ? "이 페이지 안에 있는 " + host + " 화면도 AI에게 보여줄까요?" : more ? host + "도 AI에게 보여줄까요?" : "로그인해 둔 브라우저를 AI에게 빌려줄까요?"),said(reason)),
        h("div",{class:"talk-why ui-quiet"},h("code",{},address),h("p",{},(browser === host && !ask.about.several ? "" : "‘" + browser + "’ 브라우저에서 ") + (more === "page" ? "내 계정으로 열립니다. 버튼을 누르거나 글을 쓰기 전에는 매번 묻습니다." : "AI가 내 계정으로 이 사이트를 봅니다. 다른 페이지를 열거나 버튼을 누르거나 글을 쓰기 전에는 매번 묻습니다.")),!more && local(ask.about)),
        h("div",{class:"ui-row"},button(once,() => decide(true),{kind:"main"}),further,button("거절",() => decide(false))));
}
/** How wide the seen part of a picture is for its height. */
const wide = 2.2;
/** The part of the page with every place in it, or the whole page if they lie too far apart. In parts of the page's height. */
function seenPart(shape: number, places: {y: number; height: number}[]) {
    const part = Math.min(1,shape / wide), from = Math.min(...places.map(p => p.y)) / 100, to = Math.max(...places.map(p => p.y + p.height)) / 100;
    if (!places.length) return {part,from:0};
    return to - from > part * .8 ? {part:1,from:0} : {part,from:Math.min(1 - part,Math.max(0,(from + to - part) / 2))};
}
/** A picture of the page with a number at every place, as large as the page was, so that nothing moves when it arrives. */
function shot(ask: Ask, index: number, steps: Planned[], numbered: boolean, {picture}: Acts) {
    const image = h("img",{alt:"지금 화면"}), page = h("div",{class:"borrow-page"},image), root = h("div",{class:"borrow-shot",attrs:{"aria-busy":"true"}},page);
    const places = steps.flatMap(({at},i) => at?.picture === index ? [{...at,i}] : []), [width,height] = ask.about.size.split("/").map(Number), {part,from} = seenPart(width / height,places);
    for (const [name,value] of Object.entries({"--shape":width / height,"--part":part,"--from":from})) root.style.setProperty(name,String(value));
    for (const at of places) {
        const mark = h("span",{class:"borrow-mark",data:at.x + at.width > 94 ? {wide:""} : {}},numbered && h("b",{},String(at.i + 1)));
        Object.assign(mark.style,{left:at.x + "%",top:at.y + "%",width:at.width + "%",height:at.height + "%"});
        page.append(mark);
    }
    void picture(ask.id,index).then(found => {
        root.ariaBusy = null;
        if (found) { image.onload = image.onerror = () => { URL.revokeObjectURL(found); }; image.src = found; }
        else root.replaceChildren(h("p",{class:"ui-quiet"},"화면 사진을 불러오지 못했습니다."));
    });
    return bare({class:"borrow-open",ariaLabel:"화면 전체 보기",onclick:() => { root.toggleAttribute("data-large"); }},root);
}
/** What an agent wants to do in the signed-in browser. The user agrees to exactly this. */
export function actCard(ask: Ask, acts: Acts) {
    const {address,reason,steps:given,pictures} = ask.about, steps = JSON.parse(given) as Planned[], isOne = steps.length === 1, all = steps.map(s => ({...wordsOf(s,ask.about.device === "phone"),site:s.site,row:s.row}));
    const line = ({line,typed,site,row}: typeof all[number]) => [h("span",{},line,!!row && h("span",{class:"ui-quiet"}," (" + row + ")"),!!site && h("span",{class:"ui-quiet"}," (페이지 안의 " + hostOf(site) + ")")),typed !== undefined && h("pre",{},...marked(typed))];
    return card(ask,h("div",{class:"talk-why"},h("strong",{},"AI가 " + hostOf(address) + "에서 내 계정으로 아래 일을 해도 될까요?"),said(reason)),
        isOne ? h("div",{class:"borrow-steps"},...line(all[0])) : h("ol",{class:"borrow-steps"},...all.map(one => h("li",{},...line(one)))),
        // The words first: a picture can be long, and the buttons are always in sight.
        h("p",{class:"ui-quiet"},"허락하면 내 계정에서 실제로 실행됩니다. 결제하거나 보내거나 지운 것은 되돌리지 못할 수 있습니다."),
        ...Array.from({length:Number(pictures)},(_,i) => shot(ask,i,steps,!isOne,acts)),
        h("div",{class:"ui-row"},button("허락",() => acts.decide(true),{kind:"main"}),button("거절",() => acts.decide(false))));
}
