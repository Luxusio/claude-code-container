import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Git } from "../../web/git/git.js";
import { Review } from "../../web/git/review.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A comment on a line, beside the session `a`. `able`: the sessions that can get a message. */
async function commented(able: string[]) {
    const names: Record<string,string> = {a:"가격",b:"메뉴",c:"사진"}, sent: unknown[] = [];
    const known = () => ({session:{id:"a",receives:able.includes("a")},others:["b","c"].map(id => ({id,receives:able.includes(id)}))});
    const app = {sessionName:(_: string, id: string) => names[id],request:async () => known(),failed:vi.fn(),
        change:async ({run}: {run(send: (action: string, params: object) => Promise<unknown>): Promise<unknown>}) => { await run(async (_,params) => { sent.push(params); }); return {told:true}; }};
    const folder = {checkout:"/w",repositories:[],scope:{project:"p",session:"a"},visible:true,signal:new AbortController().signal};
    const review = new Review({app,folder,compare:{mark:() => undefined,focus:() => undefined},message:{say:vi.fn()},failed:vi.fn()} as unknown as Git);
    const inside = review as unknown as {words: {value: string}; keep(back: boolean): void; target: {value: string; offered: {value: string; label: string; blocked?: string}[]; onchange(): void}; send: HTMLButtonElement; request(): Promise<void>};
    review.write({version:"v",path:"메뉴.md",line:3,removed:false,code:"김밥"});
    inside.words.value = "빼 주세요";
    inside.keep(false);
    await review.refresh();
    return {review,sent,able,target:inside.target,blocked:() => inside.send.getAttribute("aria-disabled") === "true",send:() => inside.request(),
        choose(id: string) { inside.target.value = id; inside.target.onchange(); }};
}

it("gives the request to nobody else when the session that was chosen for it has ended", async () => {
    const {review,able,target,blocked,choose,send,sent} = await commented(["a","b","c"]);
    expect(target.value).toBe("a");
    choose("b");
    able.splice(1,1);
    await review.refresh();
    expect([target.value,target.offered.find(o => o.value === "b")?.label,blocked()]).toEqual(["b","메뉴",true]);
    choose("c");
    expect([blocked(),target.offered.map(o => o.value)]).toEqual([false,["a","c"]]);
    await send();
    expect(sent).toMatchObject([{session:"c"}]);
});

it("goes on with the chosen session once that can get messages again", async () => {
    const {review,able,target,blocked,choose} = await commented(["a","b"]);
    choose("b");
    able.pop();
    await review.refresh();
    able.push("b");
    await review.refresh();
    expect([target.value,blocked()]).toEqual(["b",false]);
});
