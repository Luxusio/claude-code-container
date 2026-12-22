import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h } from "../../web/ui/element.js";
import { VirtualList } from "../../web/git/list.js";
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
