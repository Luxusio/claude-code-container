import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App, PanelEntry, Scope } from "../../web/app/contract.js";
import { inPage, standInPage, StandInElement } from "./helpers/page-elements.js";

/** The options with which the page made its dock, and the panels in it. */
const made = vi.hoisted(() => ({options:undefined as unknown as {createTabComponent(panel: {id: string}): {element: unknown}},visible:true}));
vi.mock("dockview-core",() => ({themeDark:{},createDockview(_root: unknown, options: typeof made.options) {
    made.options = options;
    let panels: {id: string; api: object}[] = [];
    const nothing = () => ({dispose() { /* nothing to end */ }});
    return {get panels() { return panels; },groups:[],activePanel:undefined,hasMaximizedGroup:() => false,layout() { /* no size */ },toJSON:() => ({grid:{root:{type:"leaf",data:{views:["session"],activeView:"session",id:"1"},size:1},orientation:"HORIZONTAL"},panels:{}}),
        addPanel({id}: {id: string}) { panels.push({id,api:{get isVisible() { return made.visible; },setActive() { /* always in front */ }}}); },
        getPanel:(id: string) => panels.find(p => p.id === id),
        // A browser gives the keyboard to the page when the element that had it is gone.
        removePanel(panel: {id: string}) { panels = panels.filter(p => p !== panel); Object.assign(document,{activeElement:document.body}); },clear() { panels = []; },
        onDidAddGroup:nothing,onDidRemoveGroup:nothing,onDidMaximizedGroupChange:nothing,onDidActivePanelChange:nothing,onDidLayoutChange:nothing};
}}));
vi.mock("../../web/app/dock-memory",() => ({releaseMeasured() { /* no memory here */ }}));
vi.mock("../../web/dashboard/arrangement",() => ({connectArrangement:() => ({load:async () => undefined,changed() { /* not saved */ },entries() { /* none */ }})}));

/** `focus` works, and leaves the element as the one that has it. */
function standInFocus() {
    standInPage();
    Object.assign(document,{activeElement:document.body,removeEventListener() { /* nobody moves a pointer */ }});
    const create = document.createElement.bind(document);
    const own = (tag: string) => { const element = create(tag); return Object.assign(element,{focus() { Object.assign(document,{activeElement:element}); }}); };
    Object.assign(document,{createElement:own,createElementNS:(_space: string, tag: string) => own(tag)});
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLIFrameElement",class { /* there is none */ });
    vi.stubGlobal("CSS",{escape:(text: string) => text});
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    vi.stubGlobal("ResizeObserver",class { observe() { /* no size */ } unobserve() { /* no size */ } disconnect() { /* no size */ } });
    vi.stubGlobal("requestAnimationFrame",() => 0);
}
beforeEach(standInFocus);
afterEach(() => { vi.unstubAllGlobals(); });

it("goes on in the session after a tool was closed, unless another tab covers it", async () => {
    const {setPage} = await import("../../web/app/page.js");
    setPage({connection:{reachable:() => new Promise(() => undefined)}} as never);
    const {mountDock} = await import("../../web/app/dock.js"), select = vi.fn(), scope: Scope = {project:"p",session:"s"};
    const root = document.createElement("div"), app = {select,failed: vi.fn(),onEvents:() => () => undefined} as unknown as App;
    const entry = {id:"git",title:"변경",load:() => new Promise(() => undefined)} as unknown as PanelEntry;
    const dock = mountDock(root,app,[entry],() => undefined);
    dock.show(scope,false);
    for (const visible of [true,false]) {
        dock.open("git");
        made.visible = visible;
        const tab = made.options.createTabComponent({id:"git"}).element as HTMLElement, close = inPage(tab).all.find(e => e.tag === "button")!;
        root.append(tab);
        close.focus();
        close.press();
        await vi.waitFor(() => { expect(document.activeElement).toBe(document.body); });
        inPage(root).replaceChildren();
    }
    expect(select.mock.calls).toEqual([[scope]]);
});

it("hands the keyboard to the history when the part of the Git panel goes away that had it", async () => {
    const {GitPanel} = await import("../../web/git/panel.js"), {CommitBox} = await import("../../web/git/commit.js"), {Message} = await import("../../web/git/message.js");
    const body = document.createElement("div"), of = {history:{graph:{body}}}, show = (part: HTMLElement, shown: boolean) => { GitPanel.prototype.showPart.call(of as never,part,shown); };
    const status = {head:"1",changes:[{id:"a",path:"a",layer:"unstaged",code:"M"}]};
    const box = new CommitBox({full:false,showPart:show,choices:{change() { /* nothing else is chosen */ }},folder:{checkout:"c",scope:{project:"p"},blocked:"",status}} as never);
    box.draw();
    const field = inPage(box.root).querySelector("textarea")!;
    field.focus();
    box.draw();
    expect(document.activeElement,"the box stays, and the user in it").toBe(field);
    status.changes = [];
    box.draw();
    expect([box.root.hidden,document.activeElement]).toEqual([true,body]);
    box.end();
    const message: InstanceType<typeof Message> = new Message({} as App,() => undefined,() => { show(message.root,false); });
    message.say("저장했습니다.");
    const close = inPage(message.root).all.filter(e => e.tag === "button").at(-1)!;
    close.focus(); close.press();
    expect([message.root.hidden,document.activeElement]).toEqual([true,body]);
});

it("keeps the menu of a line while the list is drawn anew, and gives the keyboard back to the new line", async () => {
    const {listMenu,rowMenu} = await import("../../web/ui/molecules/menu.js"), {iconButton} = await import("../../web/ui/index.js");
    const line = () => iconButton("more","더보기",undefined,{data:{key:"more:t"}}), first = line(), later = line();
    listMenu(first,() => [{label:"보관",run() { /* not pressed here */ }}]);
    const layer = document.body as unknown as StandInElement, shown = vi.fn();
    Object.assign(document,{querySelectorAll:() => [],querySelector:(selector: string) => selector.includes("more:t") ? later : null});
    Object.assign(first,{getBoundingClientRect:() => ({left:0,top:0,width:28,height:28})});
    first.dispatchEvent(new Event("click"));
    const list = layer.all.find(e => e.className === "ui-menu")!;
    Object.assign(list,{showPopover:shown,matches:() => true});
    first.dispatchEvent(new Event("pointerdown"));
    first.dispatchEvent(new Event("click"));
    expect([rowMenu().isOpenBy("more:t"),shown.mock.calls.length],"a second press only closes it").toEqual([true,0]);
    list.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
    // The list was drawn anew, and the browser leaves the focus in the closed menu for a moment.
    inPage(first).isConnected = false;
    list.querySelector("button")!.focus();
    list.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
    expect(document.activeElement).toBe(later);
});

it("opens the menu of a line with the first click while the menu of another line is open", async () => {
    const {listMenu,rowMenu} = await import("../../web/ui/molecules/menu.js"), {iconButton} = await import("../../web/ui/index.js");
    const more = iconButton("more","더보기",undefined,{data:{key:"more:a"}}), shown = vi.fn(), items = [{label:"보관",run() { /* not pressed here */ }}];
    listMenu(more,() => items);
    Object.assign(document,{querySelectorAll:() => []});
    const click = () => { more.dispatchEvent(new Event("pointerdown")); more.dispatchEvent(new Event("click")); };
    click();
    const list = (document.body as unknown as StandInElement).all.find(e => e.className === "ui-menu")!;
    Object.assign(list,{showPopover:shown,matches:() => true});
    // The right mouse button on another line.
    rowMenu().open({left:0,top:0,width:0,height:0},items,() => null);
    expect(shown).toHaveBeenCalledTimes(1);
    click();
    expect(shown).toHaveBeenCalledTimes(2);
});

it("gives the keyboard to nothing that a further Enter would act on when the thing that had it is gone", async () => {
    const {keepFocus} = await import("../../web/app/dom.js"), end = document.createElement("input"), list = document.createElement("div");
    Object.assign(list,{querySelectorAll:() => inPage(list).all});
    const draw = (...keys: string[]) => { list.replaceChildren(...keys.map(key => { const e = document.createElement("button"); e.dataset.key = key; return e; })); };
    const after = (gone: string, options?: Parameters<typeof keepFocus>[3]) => {
        draw("a:1","a:2","a:3");
        inPage(list).all.find(e => e.dataset.key === gone)!.focus();
        keepFocus(list,end,() => { draw(...["a:1","a:2","a:3"].filter(k => k !== gone)); },options);
        return document.activeElement === end ? "end" : (document.activeElement as HTMLElement).dataset.key;
    };
    expect([after("a:2"),after("a:3"),after("a:2",{became:() => "a:1"}),after("a:2",{isLeft:() => true})]).toEqual(["end","end","a:1","a:3"]);
});

it("leaves the list on the left for the search when the conversation is archived that had the keyboard", async () => {
    vi.stubGlobal("setInterval",() => 0);
    const talks = [1,2,3].map(n => ({id:"t" + n,at:n,title:"일 " + n,runtime:"codex",environment:"local",profile:"default"})), {setPage} = await import("../../web/app/page.js");
    const answer = {folders:[{path:"/w",loose:true,talks}],unplaced:0,incomplete:false}, request = async () => structuredClone(answer);
    let heard = () => { /* nobody listens yet */ };
    const store = {on(run: () => void) { heard = run; return () => undefined; },view:() => ({page:"home"}),home:() => ({elsewhere:[]}),projects:() => [],listed:() => "read",sessions:() => []};
    setPage({store,connection:{request,reachable:async () => true}} as never);
    const {createSidebar} = await import("../../web/app/sidebar.js"), {archiveChanged} = await import("../../web/sessions/talks.js");
    const app = {request,onEvents:() => () => undefined,failed:vi.fn()} as unknown as App, root = inPage(createSidebar(app,store as never,{newProject() { /* not pressed */ },newSession() { /* not pressed */ },newThere() { /* not pressed */ }}).root);
    const tree = root.querySelector("nav")!, line = (id: string) => tree.all.find(e => e.dataset.key === "a:" + id);
    for (const of of [root,tree]) Object.assign(of,{querySelectorAll:() => of.all.filter(e => e.dataset.key),querySelector:() => null});
    heard();
    await vi.waitFor(() => { expect(line("t2")).toBeDefined(); });
    line("t2")!.focus();
    answer.folders[0].talks = talks.filter(t => t.id !== "t2");
    archiveChanged();
    await vi.waitFor(() => { expect(line("t2")).toBeUndefined(); });
    expect(document.activeElement).toBe(root.all.find(e => e.tag === "input"));
});
