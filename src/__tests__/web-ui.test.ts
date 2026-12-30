import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { button, choice, clock, field, iconButton, input, notice, row, select, setButton, tabs, toggle, type NoticeKind } from "../../web/ui/index.js";
import { beside } from "../../web/ui/molecules/float.js";
import { focusKeeper } from "../../web/ui/atoms/rest.js";
import { contextMenu } from "../../web/ui/context.js";
import { lateDrawing } from "../../web/ui/organisms/late.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(standInPage);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("does nothing when a blocked button is pressed, and says why to a screen reader", () => {
    const run = vi.fn(), made = button("저장",run,{submit:true,blocked:"이름을 입력하세요."}), element = inPage(made);
    expect(element.press(),"the form around it is not sent").toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(element.getAttribute("aria-description")).toBe("이름을 입력하세요.");
    expect(made.disabled,"a disabled button could not get the focus").toBeUndefined();
    setButton(made,{blocked:""});
    expect(element.press()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(element.getAttribute("aria-description")).toBeNull();
});

it("runs once however often a busy button is pressed, and is usable again after a failure", async () => {
    let end = (_error?: Error) => { /* replaced */ };
    const run = vi.fn(() => new Promise<void>((done,fail) => { end = error => { if (error) fail(error); else done(); }; }));
    const made = button("보내기",run), element = inPage(made), unhandled = vi.fn();
    process.once("unhandledRejection",unhandled);
    element.press(); element.press();
    expect(run).toHaveBeenCalledTimes(1);
    expect(element.getAttribute("aria-busy")).toBe("true");
    expect(element.textContent,"the label keeps the width and the name").toBe("보내기");
    end();
    await vi.waitFor(() => expect(element.getAttribute("aria-busy")).toBeNull());
    element.press();
    end(new Error("x"));
    await vi.waitFor(() => expect(element.getAttribute("aria-busy")).toBeNull());
    // Whoever forgot to handle it finds it at the page, which shows it as an error of CCC.
    await vi.waitFor(() => expect(unhandled).toHaveBeenCalledTimes(1));
});

it("names an icon button and changes only what is asked for", () => {
    const made = iconButton("close","닫기",undefined,{blocked:"저장 중"}), element = inPage(made);
    expect([element.getAttribute("aria-label"),made.dataset.tip]).toEqual(["닫기","닫기"]);
    setButton(made,{busy:true});
    expect(element.getAttribute("aria-disabled")).toBe("true");
});

it("tells whether a button that switches a filter is on, and leaves other buttons without that state", () => {
    const made = button("통신",undefined,{pressed:true});
    expect(made.getAttribute("aria-pressed")).toBe("true");
    setButton(made,{pressed:false});
    expect(made.getAttribute("aria-pressed")).toBe("false");
    setButton(made,{busy:true});
    expect(made.getAttribute("aria-pressed")).toBe("false");
    expect(button("저장").getAttribute("aria-pressed")).toBeNull();
});

it("connects a field with its name, its hint and its error", () => {
    const control = input(), {root,error} = field("이름",control,{hint:"짧게"}), element = inPage(control);
    const label = inPage(root).all.find(e => e.tag === "label")!;
    expect((label as unknown as HTMLLabelElement).htmlFor).toBe(control.id);
    const withId = (id: string) => inPage(root).all.find(e => (e as unknown as HTMLElement).id === id)!;
    const described = () => element.getAttribute("aria-describedby")!.split(" ").map(id => withId(id).textContent);
    expect(described()).toEqual(["짧게"]);
    error("너무 깁니다.");
    expect([element.getAttribute("aria-invalid"),described()]).toEqual(["true",["너무 깁니다.","짧게"]]);
    error();
    expect([element.getAttribute("aria-invalid"),described()]).toEqual([null,["짧게"]]);
});

it("offers to repeat only what had no effect, and interrupts only for an error of CCC", () => {
    const offered = (kind: NoticeKind) => {
        const element = inPage(notice({kind,text:"x",...(kind === "defect" ? {incident:"1",copy:"1"} : {})},{again() { /* repeat */ },check() { /* read */ }}));
        return [element.getAttribute("role"),element.all.filter(e => e.tag === "button").map(e => e.textContent)];
    };
    expect(offered("input")).toEqual(["status",[]]);
    expect(offered("state")).toEqual(["status",[]]);
    expect(offered("outside")).toEqual(["status",["다시 시도"]]);
    expect(offered("unsure")).toEqual(["status",["상태 확인"]]);
    expect(offered("defect")).toEqual(["alert",["상태 확인","오류 정보 복사"]]);
});

it("shows the old value of a switch again when the change failed", async () => {
    const unhandled = vi.fn();
    process.once("unhandledRejection",unhandled);
    const box = inPage(toggle("알림",{onchange:() => Promise.reject(new Error("x"))})).all[0] as unknown as HTMLInputElement;
    box.checked = true;
    box.onchange!(new Event("change"));
    await vi.waitFor(() => expect(box.checked).toBe(false));
    await vi.waitFor(() => expect(unhandled).toHaveBeenCalled());
});

it("never chooses an option that is blocked, and puts no action inside a line that is a button", () => {
    expect(select([{value:"a",label:"A",blocked:"꺼짐"},{value:"b",label:"B"}],{value:"a"}).value).toBe("b");
    const line = inPage(row({title:"x",open() { /* open */ },actions:[button("닫기")]}));
    expect(line.children.map(c => (c as typeof line).tag)).toEqual(["button","button"]);
});

it("links a line only to a web page, in a new tab that knows nothing of this one", () => {
    const main = (href: string) => inPage(row({title:"x",href})).children[0] as ReturnType<typeof inPage>;
    expect(main("https://example.org/1")).toMatchObject({tag:"a",href:"https://example.org/1",target:"_blank",rel:"noopener noreferrer"});
    expect(main("javascript:alert(1)").tag).toBe("div");
    expect(inPage(row({title:"x",href:"https://example.org/1",selected:true})).children[0]).toSatisfy((el: StandInElement) => el.getAttribute("aria-current") === "true");
});

it("attaches dim() aria-description to the radio input and keeps choice focusable", () => {
    const made = choice("도구",[{value:"a",label:"A"},{value:"b",label:"B"}],{name:"tool",value:"a"});
    made.dim("b","설치되지 않음");
    const radioB = inPage(made.root).querySelectorAll("input")[1];
    expect(radioB.getAttribute("aria-description")).toBe("설치되지 않음");
});

it("does not emit premature clock oninput for incomplete 4-character time like 12:3", () => {
    const values: string[] = [];
    const made = clock({value:"09:00",oninput:v => values.push(v)});
    const el = inPage(made) as unknown as {value: string; oninput?(e: Event): void};
    el.value = "12:3";
    el.oninput?.({target:el} as unknown as Event);
    expect(values).toEqual([]);
    el.value = "12:30";
    el.oninput?.({target:el} as unknown as Event);
    expect(values).toEqual(["12:30"]);
});

it("wires select aria-controls to its listbox id and guards tabs edge cases", () => {
    const s = select([{value:"a",label:"A"}]);
    const list = inPage(s).all.find(e => e.getAttribute("role") === "listbox") ?? inPage(document.body).all.find(e => e.getAttribute("role") === "listbox");
    const controls = inPage(s).getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    if (list) expect((list as unknown as {id: string}).id).toBe(controls);

    const emptyTabs = tabs("빈 탭",[],{onselect:() => undefined});
    const kd = (inPage(emptyTabs.root) as unknown as {onkeydown?(e: unknown): void}).onkeydown;
    expect(() => kd?.({key:"ArrowLeft",altKey:false,ctrlKey:false,metaKey:false,shiftKey:false,preventDefault() {}})).not.toThrow();

    const panel = new StandInElement("div") as unknown as HTMLElement;
    const t = tabs("목록",[{id:"one",label:"하나"},{id:"two",label:"둘"}],{selected:"missing",panel,onselect:() => undefined});
    const btns = inPage(t.root).querySelectorAll("button");
    expect((btns[0] as unknown as {tabIndex: number}).tabIndex).toBe(0);
    expect((btns[0] as unknown as {id: string}).id).toBeTruthy();
    expect(inPage(panel).getAttribute("aria-labelledby")).toBeTruthy();
});

it("scopes focusKeeper inside its page boundary and handles null safely", () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    expect(() => focusKeeper(null)()).not.toThrow();
    const pages = new StandInElement("div"); pages.className = "pages";
    const pageA = new StandInElement("div"); pageA.className = "page";
    const pageB = new StandInElement("div"); pageB.className = "page";
    const btnA = new StandInElement("button"); btnA.dataset.key = "save";
    const btnB = new StandInElement("button"); btnB.dataset.key = "save";
    const focusB = vi.spyOn(btnB,"focus");
    pageA.append(btnA); pageB.append(btnB); pages.append(pageA,pageB); document.body.append(pages as unknown as Node);
    for (const el of [pages,pageA,pageB,btnA,btnB]) {
        el.matches = (sel: string) => sel.split(",").some(s => s.trim().startsWith(".") ? el.className.split(" ").includes(s.trim().slice(1)) : el.tag === s.trim());
    }
    const linkParent = (child: StandInElement, parent: StandInElement) => Object.defineProperty(child,"parentElement",{value:parent,configurable:true});
    linkParent(btnA,pageA); linkParent(btnB,pageB); linkParent(pageA,pages); linkParent(pageB,pages); linkParent(pages,inPage(document.body));
    const restore = focusKeeper(btnA as unknown as Element);
    pageA.remove(); btnA.isConnected = false;
    restore();
    expect(focusB).not.toHaveBeenCalled();
});

it("holds lateDrawing while a non-keyed/input control has aria-busy='true', flushes when cleared, and allows keyed buttons to redraw (L4)", async () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("window",{addEventListener:() => undefined});
    const observers: {cb: () => void; disconnected: boolean}[] = [];
    vi.stubGlobal("MutationObserver",class {
        entry: {cb: () => void; disconnected: boolean};
        constructor(cb: () => void) { this.entry = {cb,disconnected:false}; observers.push(this.entry); }
        observe() {}
        disconnect() { this.entry.disconnected = true; }
    });
    const box = new StandInElement("div");
    box.isConnected = true;
    const sw = new StandInElement("input");
    (sw as unknown as {tagName: string; type: string}).tagName = "INPUT";
    (sw as unknown as {type: string}).type = "checkbox";
    sw.setAttribute("role","switch");
    sw.dataset.key = "rule-1";
    sw.setAttribute("aria-busy","true");
    sw.matches = () => false;
    const keyedBtn = new StandInElement("button");
    (keyedBtn as unknown as {tagName: string}).tagName = "BUTTON";
    keyedBtn.dataset.key = "test:1";
    keyedBtn.setAttribute("aria-busy","true");
    box.append(sw,keyedBtn);
    box.querySelectorAll = (sel: string) => sel.includes("aria-busy") ? box.all.filter(e => e.getAttribute("aria-busy") === "true") : [];
    box.querySelector = (sel: string) => box.all.find(e => e.dataset.key && sel.includes(e.dataset.key)) ?? null;
    (document as unknown as {activeElement: unknown}).activeElement = sw;
    const draw = vi.fn();
    const {late} = lateDrawing(box as unknown as HTMLElement,draw);
    late();
    expect(draw).not.toHaveBeenCalled();
    // Even if focus moves away, unfocused aria-busy switch inside box still holds late().
    (document as unknown as {activeElement: unknown}).activeElement = document.body;
    late();
    expect(draw).not.toHaveBeenCalled();
    // Clearing aria-busy on the switch triggers observer callback -> disconnects and flushes even while keyed button stays busy!
    sw.removeAttribute("aria-busy");
    expect(observers.length).toBeGreaterThan(0);
    const activeObserver = observers.at(-1)!;
    activeObserver.cb();
    expect(activeObserver.disconnected).toBe(true);
    await new Promise(r => setTimeout(r,10));
    expect(draw).toHaveBeenCalledTimes(1);
});

it("opens contextMenu on a redrawn row with the same data-key inside a visible scope, and skips if deleted or hidden (L25)", async () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    const menuModule = await import("../../web/ui/molecules/menu.js");
    const openSpy = vi.fn();
    vi.spyOn(menuModule,"rowMenu").mockReturnValue({open:openSpy,close:vi.fn()} as never);

    const aside = new StandInElement("aside");
    aside.isConnected = true;
    (aside as unknown as {checkVisibility: () => boolean}).checkVisibility = () => true;
    const row1 = new StandInElement("div");
    row1.isConnected = true;
    const btn1 = new StandInElement("button");
    btn1.isConnected = true;
    btn1.dataset.key = "p:1";
    row1.append(btn1);
    aside.append(row1);
    row1.querySelector = (sel: string) => sel === "button" ? btn1 : null;
    aside.querySelector = (sel: string) => aside.all.find(e => e.dataset.key && sel.includes(e.dataset.key)) ?? null;

    let releaseItems!: (v: {label: string; run(): void}[]) => void;
    contextMenu(row1 as unknown as HTMLElement,() => new Promise(r => { releaseItems = r; }));
    const ev = Object.assign(new Event("contextmenu",{cancelable:true}),{clientX:10,clientY:20});
    Object.defineProperty(ev,"target",{value:btn1});
    btn1.closest = (sel: string) => sel.includes("input") ? null : aside;
    row1.dispatchEvent(ev);
    // Sidebar redraws row1 -> row1 & btn1 detached, new btn2 with same data-key="p:1" mounted in aside!
    row1.remove();
    row1.isConnected = false;
    btn1.isConnected = false;
    const btn2 = new StandInElement("button");
    btn2.isConnected = true;
    btn2.dataset.key = "p:1";
    aside.append(btn2);
    releaseItems([{label:"이름 변경",run:() => undefined}]);
    await vi.waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
    expect(openSpy.mock.calls[0][2]()).toBe(btn2);

    // If scope becomes hidden while items() loads, menu must NOT open.
    openSpy.mockClear();
    const row2 = new StandInElement("div");
    row2.isConnected = true;
    const btn3 = new StandInElement("button");
    btn3.isConnected = true;
    btn3.dataset.key = "p:2";
    row2.append(btn3);
    aside.append(row2);
    row2.querySelector = (sel: string) => sel === "button" ? btn3 : null;
    btn3.closest = (sel: string) => sel.includes("input") ? null : aside;
    contextMenu(row2 as unknown as HTMLElement,() => new Promise(r => { releaseItems = r; }));
    const ev2 = Object.assign(new Event("contextmenu",{cancelable:true}),{clientX:10,clientY:20});
    Object.defineProperty(ev2,"target",{value:btn3});
    row2.dispatchEvent(ev2);
    row2.remove();
    row2.isConnected = false;
    btn3.isConnected = false;
    (aside as unknown as {checkVisibility: () => boolean}).checkVisibility = () => false;
    releaseItems([{label:"이름 변경",run:() => undefined}]);
    await new Promise(r => setTimeout(r,10));
    expect(openSpy).not.toHaveBeenCalled();
});

it("refreshes an open blocked iconButton tooltip when setButton updates label", async () => {
    vi.resetModules();
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("window",{innerWidth:1000,innerHeight:800});
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",800);
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement;
        if (tag === "div") Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),configurable:true});
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
    const ui = await import("../../web/ui/index.js");
    const made = ui.iconButton("close","저장",undefined,{blocked:"읽는 중"});
    const el = inPage(made);
    el.getBoundingClientRect = () => ({left:100,top:100,right:132,bottom:132,width:32,height:32});
    el.dispatchEvent(Object.assign(new Event("pointerenter"),{pointerType:"mouse"}));
    const tipEl = inPage(document.body).all.find(e => e.className === "ui-tip")!;
    expect(tipEl).toBeDefined();
    expect(tipEl.textContent).toBe("저장\n읽는 중");
    let open = true;
    tipEl.matches = (sel?: string) => sel === ":popover-open" && open;
    const hideSpy = vi.spyOn(tipEl,"hidePopover").mockImplementation(() => { open = false; });
    const showSpy = vi.spyOn(tipEl,"showPopover").mockImplementation(() => { open = true; });
    ui.setButton(made,{label:"보내기"});
    expect(tipEl.textContent).toBe("보내기\n읽는 중");
    expect(showSpy).toHaveBeenCalled();
    ui.setButton(made,{label:"확정",blocked:"읽는 중"});
    expect(tipEl.textContent).toBe("확정\n읽는 중");
    ui.setButton(made,{blocked:""});
    expect(hideSpy).toHaveBeenCalled();
    expect(open).toBe(false);
});

it("clamps toast bottom and maxHeight so short viewports never clip above y=0 (Step 4 P2B-9)", async () => {
    vi.resetModules();
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("innerHeight",300);
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("window",{innerHeight:300,addEventListener:vi.fn()});
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement;
        if (tag === "div") {
            let open = false;
            node.showPopover = () => { open = true; };
            node.hidePopover = () => { open = false; };
            node.matches = (sel?: string) => sel === ":popover-open" && open;
            node.getBoundingClientRect = () => ({left:0,top:240,right:320,bottom:284,width:320,height:44});
        }
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
    const origAppend = document.body.append.bind(document.body);
    document.body.append = (...nodes: (Node | string)[]) => {
        for (const n of nodes) if (typeof n !== "string") Object.defineProperty(n,"parentNode",{value:document.body,configurable:true});
        return origAppend(...nodes);
    };
    const area = new StandInElement("textarea");
    (area as unknown as {checkVisibility: () => boolean}).checkVisibility = () => true;
    area.getBoundingClientRect = () => ({left:0,top:20,right:320,bottom:250,width:320,height:230});
    document.body.append(area as unknown as Node);
    (document as unknown as {querySelectorAll: (sel: string) => unknown[]}).querySelectorAll = (sel: string) =>
        sel === "textarea,[data-clear]" ? [area] : [];
    const {toast} = await import("../../web/ui/organisms/toast.js");
    const close = toast("짧은 창 메시지",{stay:true});
    const region = inPage(document.body).all.find(e => e.className === "ui-toasts")!;
    expect(region).toBeDefined();
    const bottom = parseInt(region.style.bottom,10);
    const maxHeight = parseInt(region.style.maxHeight,10);
    expect(bottom + maxHeight).toBeLessThanOrEqual(300 - 16);
    expect(maxHeight).toBeGreaterThanOrEqual(80);
    close();
});

it("movingMenu closes when scrollable ancestor (or watched list) scrolls, even after row redraw (Step 4 P2B-10)", async () => {
    vi.resetModules();
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",800);
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    const docBus = new EventTarget();
    Object.assign(document,{
        addEventListener:docBus.addEventListener.bind(docBus),
        removeEventListener:docBus.removeEventListener.bind(docBus),
        dispatchEvent:docBus.dispatchEvent.bind(docBus),
    });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement;
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        let open = false;
        node.showPopover = () => {
            open = true;
            node.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
            node.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open"}));
        };
        node.hidePopover = () => {
            if (!open) return;
            open = false;
            node.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
        };
        node.matches = (sel?: string) => sel === ":popover-open" && open;
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
    const {movingMenu} = await import("../../web/ui/molecules/menu.js");
    const scroller = document.createElement("div") as unknown as StandInElement;
    const rowEl = document.createElement("div") as unknown as StandInElement;
    scroller.append(rowEl);
    document.body.append(scroller as unknown as Node);
    Object.defineProperty(rowEl,"parentNode",{value:scroller,configurable:true});
    Object.defineProperty(scroller,"parentNode",{value:document.body,configurable:true});
    const menuCtrl = movingMenu();
    menuCtrl.open({left:10,top:10,width:100,height:24},[{label:"열기",run:() => undefined}],() => rowEl as unknown as HTMLElement,rowEl as unknown as HTMLElement);
    const listEl = inPage(document.body).all.find(e => e.className === "ui-menu")!;
    expect(listEl.matches(":popover-open")).toBe(true);
    // Scrolling the menu itself keeps it open.
    const selfScroll = new Event("scroll");
    Object.defineProperty(selfScroll,"target",{value:listEl});
    document.dispatchEvent(selfScroll);
    expect(listEl.matches(":popover-open")).toBe(true);
    // Detaching the row (redraw) while scroller stays connected still closes when scroller scrolls.
    rowEl.remove();
    const outerScroll = new Event("scroll");
    Object.defineProperty(outerScroll,"target",{value:scroller});
    document.dispatchEvent(outerScroll);
    expect(listEl.matches(":popover-open")).toBe(false);

    // 3-arg compat (like web/git/menu.ts): scrolling the watched container itself closes.
    menuCtrl.open({left:10,top:10,width:100,height:24},[{label:"열기",run:() => undefined}],() => scroller as unknown as HTMLElement);
    expect(listEl.matches(":popover-open")).toBe(true);
    const listScroll = new Event("scroll");
    Object.defineProperty(listScroll,"target",{value:scroller});
    document.dispatchEvent(listScroll);
    expect(listEl.matches(":popover-open")).toBe(false);
});

it("clock does not emit premature oninput for mid-typing Korean minutes (Step 4 P2B-11)", () => {
    const emitted: string[] = [];
    const el = clock({value:"09:00",oninput:v => emitted.push(v)});
    const box = inPage(el) as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
    box.value = "오후 3시 2";
    box.oninput?.({target:box} as unknown as Event);
    expect(emitted).toEqual([]);
    box.value = "오후 3시 20";
    box.oninput?.({target:box} as unknown as Event);
    expect(emitted).toEqual(["15:20"]);
    box.value = "오후 3시 2분";
    box.oninput?.({target:box} as unknown as Event);
    expect(emitted).toEqual(["15:20","15:02"]);
    // Mid-typing single digit still commits on change/blur.
    box.value = "오전 9시 3";
    box.oninput?.({target:box} as unknown as Event);
    expect(emitted).toEqual(["15:20","15:02"]);
    box.dispatchEvent(new Event("change"));
    expect(emitted).toEqual(["15:20","15:02","09:03"]);
});

it("notice copy failure reveals selectable fallback output with next step and cleans up on retry (Pass 6 ui #1)", async () => {
    let failCopy = true;
    vi.stubGlobal("navigator",{clipboard:{writeText:vi.fn(() => failCopy ? Promise.reject(new Error("denied")) : Promise.resolve())}});
    const selectAllChildren = vi.fn();
    vi.stubGlobal("getSelection",() => ({selectAllChildren}));
    const box = notice({kind:"defect",title:"오류",text:"실패했습니다.",copy:"번호: 4821-0937"});
    document.body.append(box as unknown as Node);
    const root = inPage(box);
    const btn = root.all.find(e => e.tag === "button" && e.textContent === "오류 정보 복사")!;
    btn.press();
    await new Promise(r => setTimeout(r));
    expect(root.textContent).toMatch(/복사하지 못했습니다\. .*직접 복사하세요\./);
    const code = root.all.find(e => e.tag === "code" && e.textContent === "번호: 4821-0937");
    expect(code).toBeDefined();
    expect(selectAllChildren).toHaveBeenCalledWith(code);
    // Successful retry clears fallback output and reports copied.
    failCopy = false;
    btn.press();
    await new Promise(r => setTimeout(r));
    expect(root.textContent).toContain("복사했습니다.");
    expect(root.all.find(e => e.tag === "code" && e.textContent === "번호: 4821-0937")).toBeUndefined();
});

it("dimmed choice option shows, updates, and hides tooltip on keyboard focus, Escape, blur, and undim (Pass 6 ui #2)", async () => {
    vi.resetModules();
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",800);
    vi.stubGlobal("addEventListener",vi.fn());
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement;
        let open = false;
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),configurable:true});
        node.showPopover = () => { open = true; };
        node.hidePopover = () => { open = false; };
        node.matches = (sel?: string) => sel === ":popover-open" && open;
        node.getBoundingClientRect = () => ({left:40,top:40,right:140,bottom:64,width:100,height:24});
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
    const {choice: makeChoice} = await import("../../web/ui/atoms/choice.js");
    const picked = makeChoice("ai",[{value:"a",label:"A"},{value:"b",label:"B"}],{name:"ai",value:"a"});
    document.body.append(picked.root as unknown as Node);
    picked.dim("b","설치되지 않음");
    const radioB = inPage(picked.root).all.find(e => e.tag === "input" && (e as unknown as {value: string}).value === "b")!;
    radioB.matches = (sel?: string) => sel === ":focus-visible";
    radioB.dispatchEvent(new Event("focus"));
    const tipEl = () => inPage(document.body).all.find(e => e.className === "ui-tip");
    expect(tipEl()?.matches(":popover-open")).toBe(true);
    expect(tipEl()?.textContent).toBe("설치되지 않음");
    // Updating dim reason renews the open tip.
    picked.dim("b","업데이트 필요");
    expect(tipEl()?.textContent).toBe("업데이트 필요");
    // Escape hides it.
    radioB.dispatchEvent(Object.assign(new Event("keydown"),{key:"Escape"}));
    expect(tipEl()?.matches(":popover-open")).toBe(false);
    // Focus again then blur hides it.
    radioB.dispatchEvent(new Event("focus"));
    expect(tipEl()?.matches(":popover-open")).toBe(true);
    radioB.dispatchEvent(new Event("blur"));
    expect(tipEl()?.matches(":popover-open")).toBe(false);
    // Focus again then clearing dim hides it.
    radioB.dispatchEvent(new Event("focus"));
    expect(tipEl()?.matches(":popover-open")).toBe(true);
    picked.dim("b","");
    expect(tipEl()?.matches(":popover-open")).toBe(false);
});

it("float beside() measures list.offsetWidth after maxHeight scrollbar widens the list (Pass 6 ui #3)", () => {
    vi.stubGlobal("innerWidth",400);
    vi.stubGlobal("innerHeight",300);
    const list = new StandInElement("div");
    Object.defineProperty(list,"offsetHeight",{get:() => list.style.maxHeight ? parseInt(list.style.maxHeight,10) : 400,configurable:true});
    // Classic Windows scrollbar adds 17px width once maxHeight clamps the tall popup.
    Object.defineProperty(list,"offsetWidth",{get:() => list.style.maxHeight ? 217 : 200,configurable:true});
    beside(list as unknown as HTMLElement,{left:350,top:20,bottom:50,right:390,width:40,height:30} as DOMRect);
    const left = parseInt(list.style.left,10);
    expect(left).toBe(175);
    expect(left + 217).toBeLessThanOrEqual(400 - 8);
});
