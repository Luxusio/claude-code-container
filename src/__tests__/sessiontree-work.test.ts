import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { workShown } from "../../web/app/tree.js";
import { stateOf } from "../../web/graph/draw.js";
import { forkBlocked } from "../../web/sessions/fork.js";
import { sessionRow } from "../../web/sessions/parts/session.js";
import { subtaskCard } from "../../web/sessions/parts/work.js";
import { createWork } from "../../web/sessions/work.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

// The terminals read the colors of a real document as soon as they are loaded. No test here opens one.
vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn(),forget:vi.fn()}));
beforeEach(() => {
    standInPage();
    vi.stubGlobal("window",new EventTarget());
});
afterEach(() => { vi.unstubAllGlobals(); workShown.clear(); });

const session = (id: string, more: Partial<Session> = {}): Session =>
    ({id,project:"p",source:"ccc",title:id,label:id,state:"running",mode:"pty",origin:"user",refs:{runtime:"claude"},...more});
const noon = new Date(2026,11,22,12,0).getTime(), later = noon + 3 * 3600_000;

it("says since when only for a state whose beginning is known", () => {
    const facts = (more: Partial<Session>) => {
        const card = inPage(subtaskCard(session("a",{createdAt:noon,...more}),{work:{running:0,waiting:0},open:() => undefined}));
        return card.querySelector(".work-since")?.textContent;
    };
    const start = facts({state:"exited",exitCode:0});
    expect(start).toMatch(/^시작 /);
    const job = (phase: string) => ({mode:"pipe" as const,state:"exited" as const,agent:{phase,job:true,queued:0,lost:0}});
    for (const more of [job("completed"),job("failed"),{state:"unknown" as const},{}]) expect(facts(more)).toBe(start);
    // Whatever an ended session reported last is over.
    expect(facts({state:"exited",activity:{state:"working",since:later}})).toBe(start);
    expect(facts({activity:{state:"waiting",since:later}})).toMatch(/부터$/);
    expect(facts({createdAt:undefined})).toBeUndefined();
});

/** The list of work of one session, with its answers under the control of the test. */
function strip(child: Session) {
    const asked: ((answer: object) => void)[] = [];
    let heard: (events: ServerEvent[], gap: boolean) => void = () => undefined;
    const unwatch = vi.fn(), parent = session("root");
    const app = {request:vi.fn(() => new Promise(done => asked.push(done))),onEvents(_types: string[], handle: typeof heard) { heard = handle; return unwatch; }};
    setPage({store:{sessions:() => [parent,child]}} as never);
    workShown.set("root",true);
    const work = createWork(app as unknown as App), root = inPage(work.root);
    Object.assign(root,{contains:() => false});
    work.show(parent);
    return {work,asked,unwatch,text:() => root.querySelector(".work-result")?.textContent,
        changed:(id: string) => heard([{sequence:1,at:1,type:"delegate.changed",project:"p",session:id}],false),missed:() => heard([],true)};
}
const settle = () => new Promise(done => setTimeout(done));
const ended = {parent:"root",state:"exited" as const,agent:{phase:"completed",job:true,queued:0,lost:0}};

it("asks again for a result that the server was still reading, although the list stays the same", async () => {
    const {work,asked,text,changed,missed,unwatch} = strip(session("job",{...ended,mode:"pipe"}));
    expect(asked).toHaveLength(1);
    // The text arrives while the first answer is on its way back.
    changed("job");
    expect(asked).toHaveLength(2);
    asked[1]({phase:"completed",result:"THE ANSWER"});
    await settle();
    asked[0]({phase:"completed",reading:true});
    await settle();
    expect(text()).toBe("THE ANSWER");
    missed();
    asked[2]({phase:"completed",reading:true});
    await settle();
    expect(text()).toBe("결과를 읽는 중입니다.");
    changed("another");
    expect(asked).toHaveLength(3);
    changed("job");
    asked[3]({phase:"completed"});
    await settle();
    expect(text()).toBe("남긴 내용이 없습니다.");
    work.dispose();
    expect(unwatch).toHaveBeenCalledOnce();
});

it("shows the answer of a task in its card as one plain line", async () => {
    const {asked,text} = strip(session("job",{...ended,mode:"pipe"}));
    asked[0]({phase:"completed",result:"## 결론\n\n**서버**에 저장하세요.\n- 남습니다"});
    await settle();
    expect(text()).toBe("결론 서버에 저장하세요. · 남습니다");
});

it("shows the result of a task whoever asked for it, also when the terminal owner no longer lists it", async () => {
    for (const origin of ["user","agent"] as const) {
        const {asked,text} = strip(session("job",{...ended,origin,source:"external",mode:undefined}));
        expect(asked,origin).toHaveLength(1);
        asked[0]({phase:"completed",result:"THE ANSWER"});
        await settle();
        expect(text(),origin).toBe("THE ANSWER");
    }
    // A terminal of the user has no result.
    expect(strip(session("open",{...ended,origin:"agent",source:"external",mode:undefined,agent:{...ended.agent,job:false}})).asked).toHaveLength(0);
});

it("shows the same words for the same facts in tree, card and graph", () => {
    const nothing = () => undefined, options = {depth:0,work:{running:0,waiting:0},project:"p",open:nothing,rename:nothing,openWork:nothing};
    const agent = (phase: string, job: boolean) => ({agent:{phase,job,queued:0,lost:0}});
    const outside = {source:"external" as const,mode:undefined};
    const cases: [Partial<Session>,string][] = [
        [{...outside,state:"unknown",...agent("unknown",false)},"상태 미확인"],
        [{state:"lost",...agent("unknown",false)},"연결 유실"],
        // The user ended what CCC had lost sight of. A terminal has no result that could be missing.
        [{state:"exited",...agent("unknown",false)},"종료됨"],
        [{...outside,state:"exited",...agent("unknown",false)},"종료됨"],
        [{mode:"pipe",state:"exited",...agent("unknown",true)},"종료됨 · 결과 미확인"],
        [{...outside,state:"exited",...agent("unknown",true)},"종료됨 · 결과 미확인"],
        [{...outside,state:"exited",...agent("failed",true)},"실패"],
        [{state:"exited",exitCode:3},"오류로 종료됨 (코드 3)"],
    ];
    for (const [more,label] of cases) {
        const s = session("a",{title:"Codex 1",label:"Codex 1",refs:{runtime:"codex"},...more}), {state,exitCode} = s;
        const small = inPage(sessionRow(s,options)[0]).all.find(e => e.tag === "small")?.textContent;
        const card = inPage(subtaskCard(s,{work:options.work,open:nothing})).querySelector(".work-state")?.textContent;
        const graph = stateOf({state,exitCode,phase:s.agent?.phase,job:s.agent?.job,completed:false,runtime:"codex"}).label;
        expect([small,card,graph],JSON.stringify(more)).toEqual([label,label,label]);
    }
    const open = session("a",{...outside,title:"Codex",label:"Codex",...agent("open",false)});
    expect(inPage(sessionRow(open,options)[0]).all.find(e => e.tag === "small")?.textContent).toBe("다른 터미널");
});

it("asks for a first message before a copy only while the session runs", () => {
    expect(forkBlocked(session("a",{fork:"unknown"}))).toContain("첫 메시지를 보낸 뒤");
    for (const state of ["exited","lost","unknown"] as const) {
        expect(forkBlocked(session("a",{fork:"unknown",state}))).toMatch(/알 수 없습니다/);
        expect(forkBlocked(session("a",{fork:"ready",state}))).toBe("");
    }
});
