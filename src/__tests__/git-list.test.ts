import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h } from "../../web/ui/element.js";
import { Changes } from "../../web/git/changes.js";
import { Conflicts } from "../../web/git/conflicts.js";
import { DiffView } from "../../web/git/diff.js";
import { GraphView } from "../../web/git/graph.js";
import { VirtualList } from "../../web/git/list.js";
import type { Conflict, DiffResult, Row } from "../git/domain/model.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

/** What the browser does with a list: without a height it neither takes nor tells a scroll position. */
let screen: {height: number; top: number};
let resized: () => void;
beforeEach(() => {
    standInPage();
    vi.stubGlobal("ResizeObserver",class {
        constructor(run: () => void) { resized = run; }
        observe() { /* the test says when the height is another one */ }
        disconnect() { /* nothing to end */ }
    });
    vi.stubGlobal("requestAnimationFrame",(run: () => void) => {
        run();
        return 0;
    });
    screen = {height:100,top:0};
});
afterEach(() => { vi.unstubAllGlobals(); });

function open(count: number) {
    const host = h("div");
    Object.defineProperties(host,{
        clientHeight:{get:() => screen.height},
        scrollTop:{get:() => screen.height ? screen.top : 0,set(top: number) {
            if (screen.height) screen.top = Math.max(0,Math.min(top,Math.max(0,list.count * 10 - screen.height)));
        }},
    });
    const list = new VirtualList(host,10,i => h("p",{},String(i)));
    Object.assign(inPage(host).children[0],{contains:() => false});
    list.reset(count);
    return {list,scroll(top: number) {
        host.scrollTop = top;
        host.dispatchEvent(new Event("scroll"));
    },height(next: number) {
        screen.height = next;
        resized();
    },current:() => inPage(host).getAttribute("aria-activedescendant")};
}

it("keeps its place while it has no height, and moves it with its lines", () => {
    const {list,scroll,height} = open(100);
    scroll(400);
    height(0);
    expect(list.first).toBe(40);
    list.move(8);
    list.reset(108);
    list.move(2);
    list.reset(110);
    expect(screen.top).toBe(400);
    height(100);
    expect([screen.top,list.first]).toEqual([500,50]);
    // What the user does from now on counts again.
    scroll(30);
    height(120);
    expect(screen.top).toBe(30);
});
it("draws its lines although it was hidden and shown again before the browser could tell", () => {
    const frames: (() => void)[] = [], {list} = open(3);
    vi.stubGlobal("requestAnimationFrame",(run: () => void) => frames.push(run));
    screen.height = 0; list.reset(2); expect(list.row(0)).toBeUndefined();
    screen.height = 100; frames.shift()!(); expect(list.row(1)).toBeDefined();
    // It stays hidden this time. Then the observer tells, and nothing runs in every frame meanwhile.
    screen.height = 0; list.reset(3); frames.shift()!(); expect(frames).toEqual([]);
});
it("brings the cursor into view as soon as it has a height", () => {
    const {list,height} = open(100);
    height(0);
    list.at = 50;
    list.want("middle");
    list.want("near");
    list.reset();
    height(100);
    expect(screen.top).toBe(450);
    list.at = 52;
    list.want("near");
    list.reset();
    expect(screen.top,"it was in view").toBe(450);
});
it("goes on from no line as long as nobody knows where the cursor is", () => {
    const {list,current} = open(100);
    list.at = 3;
    list.lost = true;
    list.want("near");
    list.reset();
    expect([list.target("ArrowDown"),list.waits("ArrowDown"),current()]).toEqual([undefined,true,null]);
    expect([list.target("End"),list.waits("End"),list.waits("Tab")]).toEqual([99,false,false]);
    list.at = 60;
    list.lost = false;
    list.reset();
    expect([screen.top,list.target("ArrowDown")]).toEqual([510,61]);
    expect(current()).not.toBeNull();
});
it("starts again for other contents, also while it has no height", () => {
    const {list,scroll,height} = open(100);
    scroll(400);
    list.host.scrollLeft = 70;
    height(0);
    list.home();
    list.reset(50);
    height(100);
    expect([screen.top,list.host.scrollLeft,list.at]).toEqual([0,0,0]);
    // Only once: the user may go to the right again.
    list.host.scrollLeft = 70;
    list.go(30);
    expect(list.host.scrollLeft).toBe(70);
});

/** Gives a list room, so that it draws its lines. */
const roomy = <T extends object>(body: T) => Object.defineProperties(body,{clientHeight:{value:1000},scrollTop:{value:0,writable:true}});
const file = (path: string, layer: Row["layer"] = "untracked") => ({id:layer + path,path,code:"?",layer,seen:"1"}) as Row;

it.each([true,false])("stages all files, also those that the list had no room for, and each of them once: panel visible %s", async visible => {
    const waiting = Array.from({length:2300},(_,i) => file(String(i).padStart(4,"0"))), sent: string[][] = [];
    let now = {changes:waiting.slice(0,1000),truncated:true,unlisted:0};
    // A hidden panel does not read by itself, so its list stays as it was.
    const folder = {visible,status:now,now:async () => now,changes:1000,blocked:"",locked:() => false,hold:(work: () => unknown) => work()};
    const runAll = async ([{request}]: {request: {files: string[]}}[]) => {
        sent.push(request.files);
        waiting.splice(0,1000);
        now = {changes:[...waiting.slice(0,1000),file("staged","staged")],truncated:true,unlisted:0};
        if (visible) folder.status = now;
        return true;
    };
    const changes = new Changes({full:true,folder,runAll,choices:{now:() => () => true},compare:{showsRow:() => false}} as never);
    roomy(changes.body);
    changes.draw();
    const all = inPage(changes.body).all.find(e => e.className.includes("git-stage") && e.textContent.startsWith("모두"))!;
    all.press();
    await vi.waitFor(() => expect(sent.map(ids => ids.length)).toEqual([1000,1000,300]));
    expect(new Set(sent.flat()).size).toBe(2300);
});

it("gives back what was typed for a conflict that is gone, unless it is in the file", async () => {
    const giveBack = vi.fn(), side = {label:"",exists:true,text:""}, confirm = async () => true;
    const conflict = {id:"a",seen:"1",path:"src/a.ts",kind:"",base:side,ours:side,theirs:side,result:{...side,text:"old",editable:true,crlf:false}} satisfies Conflict;
    let leave = () => { /* stays */ };
    const folder = {checkout:"c",status:undefined,read:async () => conflict,poll:async () => undefined,write:async () => { leave(); return {told:false}; }};
    const conflicts = new Conflicts({folder,message:{giveBack,refusal:() => () => { /* nothing was said before */ },done() { /* nothing was said before */ }},app:{confirm},compare:{close() { /* nothing is drawn */ }},choices:{now:() => () => true}} as never);
    const type = async (text: string) => {
        await conflicts.load({id:"a"} as Row,() => true);
        Object.assign(inPage(conflicts.root).querySelector("textarea")!,{value:text});
    };
    await type("mine");
    conflicts.put();
    conflicts.keep([{id:"a"} as Row]);
    expect(giveBack).not.toHaveBeenCalled();
    conflicts.keep([]);
    expect(giveBack.mock.calls).toEqual([[expect.stringMatching(/^src\/a\.ts.*복사하세요/),"mine"]]);
    expect(conflicts.dirty).toBe(false);
    // Saved while the user went to another file.
    await type("saved");
    leave = () => { conflicts.put(); };
    inPage(conflicts.root).all.find(e => e.tag === "button" && e.textContent === "이 내용으로 해결")!.press();
    await vi.waitFor(() => expect(conflicts.dirty).toBe(false));
    conflicts.keep([]);
    expect(giveBack).toHaveBeenCalledTimes(1);
});

it("writes out signs that turn the direction of code", () => {
    const view = new DiffView();
    roomy(view.body);
    view.show({lines:["@@ -0,0 +1 @@","+a\u202eb\u2066c"]} as DiffResult);
    expect(inPage(view.body).textContent).toContain("aU+202EbU+2066c");
});

it("says in the graph that there are more changes than the list has", async () => {
    async function line(more: boolean) {
        const graph = new GraphView({changes:() => ({edited:1000,added:500,removed:0,more}),working:() => true,choices:{change() { /* nothing is chosen */ }},load:async () => ({graph:"g",total:0,rows:[]})} as never);
        roomy(graph.body);
        await graph.reload(() => true);
        return inPage(graph.body).textContent;
    }
    expect(await line(true)).toBe("작업 중인 변경 1500+개1000+500+");
    expect(await line(false)).toBe("작업 중인 변경 1500개1000500");
});

it("asks for the width of the graph once and not for every line, because the browser arranges the whole page for each answer", async () => {
    const rows = Array.from({length:30},(_,i) => ({sha:"s" + i,parents:[],lane:0,through:[],into:[],out:[],refs:[],author:"A",at:0,subject:"t"}));
    const graph = new GraphView({changes:() => ({edited:0,added:0,removed:0}),working:() => true,labels:() => [],choices:{change() { /* nothing is chosen */ },now:() => () => true},
        attempt:async (_: string, run: (current: () => boolean) => Promise<void>) => { await run(() => true); return true; },load:async ({count}: {count: number}) => ({graph:"g",total:30,rows:count > 1 ? rows : []})} as never);
    roomy(graph.body);
    const width = vi.fn(() => 500);
    Object.defineProperty(graph.body,"clientWidth",{get:width});
    await graph.reload(() => true);
    await vi.waitFor(() => { expect(inPage(graph.body).textContent).toContain("t"); });
    width.mockClear();
    graph.redraw();
    expect(width.mock.calls.length).toBeLessThan(4);
});

it("leaves the lines as they are while the user holds one, so that the click reaches it", () => {
    vi.useFakeTimers();
    const page = new EventTarget();
    vi.stubGlobal("window",page);
    const {list} = open(5), press = () => { const line = list.row(2)!; (inPage(list.host).children[0] as unknown as EventTarget).dispatchEvent(new Event("pointerdown")); return line; };
    const release = () => { page.dispatchEvent(new Event("pointerup")); };
    const drawn = vi.fn(() => { if (!list.late(drawn)) list.reset(7); });
    let line = press();
    drawn();
    list.draw();
    expect([list.row(2) === line,list.count]).toEqual([true,5]);
    release();
    // The click comes now. What it draws itself does not replace what waits.
    expect(list.row(2)).toBe(line);
    list.reset();
    vi.runAllTimers();
    expect([list.row(2) === line,list.count]).toEqual([false,7]);
    expect(drawn).toHaveBeenCalledTimes(2);
    // Other contents do not wait, because the click would be meant for something else.
    line = press();
    list.home();
    list.reset(3);
    expect(list.row(2)).not.toBe(line);
    release();
    vi.runAllTimers();
    vi.useRealTimers();
});

it("does not wait for the end of a press that a menu took, and waits for the click of a finger", () => {
    vi.useFakeTimers();
    const page = new EventTarget(), {list} = (vi.stubGlobal("window",page), open(5)), lines = inPage(list.host).children[0] as unknown as EventTarget;
    const says = (at: EventTarget, name: string, more = {}) => at.dispatchEvent(Object.assign(new Event(name),more));
    says(lines,"pointerdown",{button:2});
    list.reset(6);
    says(lines,"pointerdown",{button:0});
    says(page,"contextmenu");
    list.reset(7);
    const line = list.row(2);
    says(lines,"pointerdown",{button:0});
    says(page,"pointerup",{pointerType:"touch"});
    list.reset(8);
    vi.advanceTimersByTime(100);
    expect(list.row(2)).toBe(line);
    says(page,"click");
    vi.advanceTimersByTime(0);
    expect(list.row(2)).not.toBe(line);
    // A finger that moved away makes no click.
    const next = list.row(2);
    says(lines,"pointerdown",{button:0});
    says(page,"pointerup",{pointerType:"touch"});
    list.reset(9);
    vi.runAllTimers();
    expect(list.row(2)).not.toBe(next);
    vi.useRealTimers();
});
