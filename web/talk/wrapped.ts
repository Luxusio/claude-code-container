import { piecesOf, type Piece, type Proof } from "../../src/talk/domain/wrapped.js";
import { markdown } from "../assistant/markdown";
import { button } from "../ui/atoms/button";
import { icon } from "../ui/atoms/icon";
import { h, type Child } from "../ui/element";
import { details } from "../ui/molecules/layout";

type Other = Extract<Piece,{by: "session"}>;
/** Text above this stands folded to a few lines. */
const long = 700;
const names: Record<string,string> = {coordinator:"총괄 대화",main:"메인 대화"};
const knownName = (who: string) => Object.hasOwn(names,who) ? names[who] : undefined;
/** An address says nothing to the user. */
const displayName = (who: string) => knownName(who) ?? (who && !/^(uds:|local_|session_)/.test(who) ? who : "");
const sameSender = (a: Other, b: Other) => a.who === b.who && Boolean(a.agent) === Boolean(b.agent);
/** Only what the tag proves. Without a note of the CLI it could be typed text, so the label then says what is written there and no more. */
export function senderOf({who,agent,quoted}: Omit<Other,"by" | "text">, isSure: boolean) {
    const raw = displayName(who), name = knownName(who) ?? (raw ? "‘" + raw + "’" : "");
    const what = agent ? (name ? "하위 에이전트 " + name : "하위 에이전트") + "의 보고" : (name || "다른 대화") + (quoted ? "의 앞선 메시지" : "의 메시지");
    return isSure ? what : what + " · 확인 안 됨";
}
/** A long text shows its beginning. The rest comes with a press, in place. */
function folded(text: string, content: HTMLElement[]) {
    const body = h("div",{class:"talk-answer"},...content);
    if (text.length < long && text.split("\n").length < 14) return [body];
    body.classList.add("talk-long");
    const more = button("더 보기",() => { const isOpen = body.classList.toggle("open"); more.querySelector(".ui-label")!.textContent = isOpen ? "접기" : "더 보기"; more.setAttribute("aria-expanded",String(isOpen)); },{kind:"quiet"});
    more.setAttribute("aria-expanded","false");
    return [body,more];
}
/** What other sessions said stands in one block, each quote in it in one of its own. */
function others(pieces: Other[], isSure: boolean) {
    const main = pieces.find(p => !p.quoted) ?? pieces[0];
    return h("div",{class:"talk-told"},h("div",{class:"talk-from"},icon(isSure ? "messages" : "warning"),senderOf(main,isSure)),...pieces.map(p => {
        if (!p.quoted) return h("div",{},...folded(p.text,markdown(p.text)));
        const from = displayName(p.who);
        return h("blockquote",{class:"talk-quote"},p.who !== main.who && from && h("div",{class:"talk-from"},from),...folded(p.text,markdown(p.text)));
    }));
}
/** A message that programs wrapped, by what it holds. The original is one press away, so nothing is lost. `words`: draws what the user wrote. */
export function wrapped(raw: string, proof: Proof | undefined, words: (text: string) => Child[]): HTMLElement[] {
    const pieces = piecesOf(raw,proof) ?? [], isSure = proof === "given", out: HTMLElement[] = [];
    const own = (...children: Child[]) => h("div",{class:"talk-own"},...children), all = (text: string) => h("pre",{class:"talk-raw"},text);
    let group: Other[] = [];
    const flush = () => { if (group.length) out.push(others(group,isSure)); group = []; };
    for (const p of pieces) {
        if (p.by === "session") {
            const main = group.find(g => !g.quoted);
            if (main && (p.quoted || !sameSender(main,p))) flush();
            group.push(p);
            continue;
        }
        if (p.by === "machine" && p.what === "fixed") continue;
        flush();
        if (p.by === "user") out.push(own(...words(p.text),p.passed && h("div",{class:"talk-note"},h("span",{class:"ui-quiet"},isSure ? "다른 대화에서 전달됨" : "내 말로 표시된 글 · 확인 안 됨"))));
        else if (p.by === "pasted") out.push(own(h("div",{class:"talk-pasted"},details("붙여 넣은 글 · " + p.text.split("\n").length + "줄",[all(p.text)]))));
        else if (p.what === "command") out.push(own(h("code",{class:"talk-bubble talk-command"},p.about)));
        else if (p.what === "files") out.push(own(h("div",{class:"talk-note"},h("span",{class:"ui-quiet"},"첨부 파일: " + p.about))));
        else if (p.what === "output") out.push(details("명령 결과",[all(p.text)]));
        else if (p.what === "task") {
            const title = "백그라운드 작업 " + {failed:"실패",done:"완료",news:"알림"}[p.state ?? "news"] + (p.about ? " · " + p.about : "");
            const line = p.text ? details(title,[h("div",{class:"talk-answer"},...markdown(p.text))]) : h("div",{class:"talk-task"},icon(p.state === "failed" ? "warning" : p.state === "done" ? "check" : "messages"),title);
            line.dataset.state = p.state ?? "news";
            out.push(line);
        }
        else out.push(h("div",{class:"talk-told"},h("div",{class:"talk-from"},"자동으로 추가된 글"),...folded(p.text,markdown(p.text))));
    }
    flush();
    if (!out.length) out.push(h("div",{class:"talk-task"},"AI에게만 보낸 안내"));
    const original = details("원문 보기",[all(raw)]);
    original.classList.add("talk-original");
    if (pieces.every(p => p.by !== "session" && (p.by !== "machine" || p.what === "fixed" || p.what === "command" || p.what === "files"))) original.classList.add("talk-mine");
    return [...out,original];
}
