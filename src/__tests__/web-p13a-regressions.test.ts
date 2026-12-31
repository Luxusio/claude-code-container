import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const htmlEl = inPage(document.createElement("html"));
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        activeElement:body,
        hidden:false,
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",class FakeTextArea {});
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
        navigator:{platform:"Win32"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("addEventListener",win.addEventListener.bind(win));
    vi.stubGlobal("removeEventListener",win.removeEventListener.bind(win));
    return {body};
}

describe("Pass 13 Wave A regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("ui #1: fileField restores hidden.files on cancel via DataTransfer, and clears cleanly if DataTransfer throws", async () => {
        setupDom();
        const {fileField} = await import("../../web/ui/molecules/file-field.js");
        const onChange = vi.fn();
        const fakeFile = {name:"a.json"} as File;

        class FakeDT {
            private list: File[] = [];
            items = {add:(f: File) => { this.list.push(f); }};
            get files() { return this.list as unknown as FileList; }
        }
        vi.stubGlobal("DataTransfer",FakeDT);

        const ff = fileField({accept:".json",name:"file",onchange:onChange});
        const inputEl = inPage(ff.root).all.find(e => e.tag === "input")! as StandInElement & {
            value: string; files: FileList; click(): void; onchange?(): void; oncancel?(): void;
        };
        inputEl.click = () => undefined;
        inputEl.files = [fakeFile] as unknown as FileList;
        inputEl.onchange?.();
        expect(ff.file).toBe(fakeFile);
        expect(inPage(ff.root).textContent).toContain("a.json");
        expect(onChange).toHaveBeenCalledTimes(1);

        // Press button (clears value & files), then cancel -> DataTransfer restores hidden.files without firing onchange:
        inPage(ff.control).press();
        inputEl.files = [] as unknown as FileList;
        inputEl.oncancel?.();
        expect(inputEl.files).toHaveLength(1);
        expect(inputEl.files[0]).toBe(fakeFile);
        expect(ff.file).toBe(fakeFile);
        expect(onChange).toHaveBeenCalledTimes(1);

        // Fallback when DataTransfer is unavailable/throws -> clears file, resets label, and notifies onchange(undefined):
        vi.stubGlobal("DataTransfer",class { constructor() { throw new Error("unsupported"); } });
        inPage(ff.control).press();
        inputEl.files = [] as unknown as FileList;
        inputEl.oncancel?.();
        expect(ff.file).toBeUndefined();
        expect(inPage(ff.root).textContent).toContain("고른 파일 없음");
        expect(onChange).toHaveBeenLastCalledWith(undefined);
    });

    it("ui #2: dialog() honors explicit back target even when browser restores openerActive before close event, while respecting intentional focus changes", async () => {
        const {body} = setupDom();
        const {dialog} = await import("../../web/ui/organisms/dialog.js");
        const mkBtn = (label: string) => {
            const b = inPage(document.createElement("button"));
            b.textContent = label;
            const spy = vi.fn(() => { (document as unknown as {activeElement: unknown}).activeElement = b; });
            b.focus = spy;
            body.append(b);
            return {el:b,spy};
        };
        const btnA = mkBtn("A"), btnB = mkBtn("B"), btnC = mkBtn("C");

        // Case 1: btnA is focused when dialog opens with explicit back: btnB; browser restores activeElement = btnA on close -> giveBack focuses btnB!
        btnA.el.focus();
        btnB.spy.mockClear();
        let closeDlg!: () => void;
        const p1 = dialog("테스트",close => { closeDlg = () => close(); return []; },{back:btnB.el as unknown as Element});
        (document as unknown as {activeElement: unknown}).activeElement = btnA.el;
        closeDlg();
        await p1;
        expect(btnB.spy).toHaveBeenCalledTimes(1);

        // Case 2: close handler intentionally moves focus to btnC (!== btnA) -> giveBack does NOT override btnC!
        btnA.el.focus();
        btnB.spy.mockClear();
        btnC.spy.mockClear();
        const p2 = dialog("테스트2",close => { closeDlg = () => { close(); btnC.el.focus(); }; return []; },{back:btnB.el as unknown as Element});
        closeDlg();
        await p2;
        expect(btnC.spy).toHaveBeenCalledTimes(1);
        expect(btnB.spy).not.toHaveBeenCalled();
    });

    it("sessions #3: sessionRow includes queued message count in aria-label and tip and marks visual badge aria-hidden", async () => {
        setupDom();
        const {sessionRow} = await import("../../web/sessions/parts/session.js");
        const [rowWithQ] = sessionRow(
            {id:"s1",project:"p",source:"ccc",title:"알파",state:"running",refs:{runtime:"claude"},agent:{phase:"running",queued:3}} as never,
            {depth:0,work:{running:0,waiting:0},project:"p",open:vi.fn(),rename:vi.fn(),openWork:vi.fn()},
        );
        const btnWithQ = inPage(rowWithQ).all.find(e => e.dataset.key === "s:s1")!;
        expect(btnWithQ.getAttribute("aria-label") ?? (btnWithQ as unknown as {ariaLabel?: string}).ariaLabel).toContain("대기 메시지 3개");
        expect(btnWithQ.dataset.tip).toContain("대기 메시지 3개");
        const badge = btnWithQ.all.find(e => e.className.split(" ").includes("count"))!;
        expect(badge.getAttribute("aria-hidden")).toBe("true");
        expect(badge.textContent).toBe("3");

        const [rowNoQ] = sessionRow(
            {id:"s2",project:"p",source:"ccc",title:"베타",state:"running",refs:{runtime:"claude"},agent:{phase:"running",queued:0}} as never,
            {depth:0,work:{running:0,waiting:0},project:"p",open:vi.fn(),rename:vi.fn(),openWork:vi.fn()},
        );
        const btnNoQ = inPage(rowNoQ).all.find(e => e.dataset.key === "s:s2")!;
        expect(btnNoQ.getAttribute("aria-label") ?? (btnNoQ as unknown as {ariaLabel?: string}).ariaLabel).not.toContain("대기 메시지");
    });

    it("graph #4: drawGraph initializes role=button nodes with aria-pressed=false", async () => {
        setupDom();
        const {drawGraph} = await import("../../web/graph/draw.js");
        const {svg} = drawGraph({
            sessions:[{id:"s1",title:"하나",state:"running",runtime:"claude",project:"p"}],
            checkouts:[],
            edges:[],
        } as never,{own:"s1",search:"",projects:new Map([["p","가게"]]),kinds:new Set(["created"]),showEnded:true,showCheckouts:false} as never);
        const node = inPage(svg).all.find(e => e.getAttribute("data-id") === "s1")!;
        expect(node.getAttribute("role")).toBe("button");
        expect(node.getAttribute("aria-pressed")).toBe("false");
    });

    it("talk #2: viewer ArrowRight prevents default in fit mode, and yields without advancing when [data-actual] overflows horizontally", async () => {
        const {body} = setupDom();
        const {openPictures} = await import("../../web/talk/viewer.js");
        const p1 = {key:"p1",url:"data:image/png;base64,a",name:"first.png",pins:[],draft:[]};
        const p2 = {key:"p2",url:"data:image/png;base64,b",name:"second.png",pins:[],draft:[]};
        openPictures({} as never,[p1,p2],0,undefined,vi.fn(),vi.fn());
        const box = body.all.find(e => e.tag === "dialog")!;
        const stage = box.all.find(e => e.className.split(" ").includes("talk-stage"))!;
        const nameEl = box.all.find(e => e.tag === "strong")!;
        expect(nameEl.textContent).toBe("first.png");

        // Fit mode -> ArrowRight calls preventDefault and advances to second.png:
        const ev1 = Object.assign(new Event("keydown",{cancelable:true}),{key:"ArrowRight",altKey:false,ctrlKey:false,metaKey:false,shiftKey:false});
        box.dispatchEvent(ev1);
        expect(ev1.defaultPrevented).toBe(true);
        expect(nameEl.textContent).toBe("second.png");

        // Actual-size mode with horizontal overflow -> ArrowLeft yields (does NOT preventDefault and does NOT change picture):
        box.setAttribute("data-actual","");
        Object.assign(stage,{scrollWidth:1200,clientWidth:600});
        const ev2 = Object.assign(new Event("keydown",{cancelable:true}),{key:"ArrowLeft",altKey:false,ctrlKey:false,metaKey:false,shiftKey:false});
        box.dispatchEvent(ev2);
        expect(ev2.defaultPrevented).toBe(false);
        expect(nameEl.textContent).toBe("second.png");

        // Actual-size mode WITHOUT horizontal overflow -> ArrowLeft still prevents default and goes back to first.png:
        Object.assign(stage,{scrollWidth:400,clientWidth:600});
        const ev3 = Object.assign(new Event("keydown",{cancelable:true}),{key:"ArrowLeft",altKey:false,ctrlKey:false,metaKey:false,shiftKey:false});
        box.dispatchEvent(ev3);
        expect(ev3.defaultPrevented).toBe(true);
        expect(nameEl.textContent).toBe("first.png");
    });

    it("environments #3: start() passes full target scope (including checkout and profile) in app.change of", async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        setPage({store:{on:() => () => undefined,projects:() => [],project:() => undefined},connection:{online:() => true,onChange:() => () => undefined}} as never);
        const {mount} = await import("../../web/environments/panel.js");
        const changeCalls: {of?: unknown}[] = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1/main",state:"ready"},{id:"c2",path:"/p1/feat",state:"ready"}]}]};
                if (action === "environmentList") return {environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true}],profiles:["default","work"],standard:{environment:"docker",profile:"default"},project:{environment:"docker",profile:"work"},effective:{environment:"docker",profile:"work"}};
                if (action === "environmentLeft") return {containers:[]};
                if (action === "environmentState") return {container:{state:"stopped",id:"ct1",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null};
                return {};
            }),
            change:vi.fn(async (opts: {of?: unknown; run: (s: unknown) => Promise<unknown>}) => {
                changeCalls.push({of:opts.of});
                return {value:await opts.run(async () => ({})),told:false};
            }),
            onEvents:vi.fn(() => () => undefined),
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),open:vi.fn(),select:vi.fn(),
        };
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app as never,{project:"p1",checkout:"c2"});
        try {
            panel.setVisible(true);
            await vi.waitFor(() => expect(root.all.some(e => e.tag === "button" && e.textContent === "시작")).toBe(true));
            const startBtn = root.all.find(e => e.tag === "button" && e.textContent === "시작")!;
            startBtn.press();
            await vi.waitFor(() => expect(changeCalls).toHaveLength(1));
            expect(changeCalls[0].of).toEqual({project:"p1",checkout:"c2",profile:"work"});
        } finally {
            panel.dispose();
        }
    });

    it("ui leave(): blurs focused descendant before aria-hidden, sets inert+aria-hidden, skips outside focus, and tolerates mock DOM without blur", async () => {
        const {body} = setupDom();
        const {leave} = await import("../../web/ui/leave.js");
        const order: string[] = [];
        const box = inPage(document.createElement("div"));
        const child = inPage(document.createElement("button"));
        const outside = inPage(document.createElement("button"));
        box.append(child);
        body.append(box,outside);

        let resolveAnim!: () => void;
        const finished = new Promise<void>(r => { resolveAnim = r; });
        const origSetAttr = box.setAttribute.bind(box);
        box.setAttribute = (k: string, v: string) => {
            if (k === "aria-hidden") order.push("aria-hidden:" + v);
            origSetAttr(k,v);
        };
        (child as unknown as {blur: () => void}).blur = () => {
            order.push("blur");
            (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        (box as unknown as {getAnimations: () => unknown[]}).getAnimations = () => [
            {effect:{getTiming:() => ({iterations:1})},finished},
        ];

        (document as unknown as {activeElement: unknown}).activeElement = child;
        const gone = vi.fn();
        leave(box as unknown as HTMLElement,gone);

        expect(order).toEqual(["blur","aria-hidden:true"]);
        expect((box as unknown as HTMLElement).inert).toBe(true);
        expect(box.getAttribute("aria-hidden")).toBe("true");
        expect(document.activeElement).toBe(body);
        expect(gone).not.toHaveBeenCalled();

        resolveAnim();
        await Promise.resolve();
        await Promise.resolve();
        expect(gone).toHaveBeenCalledTimes(1);

        // Active element outside leaving element must NOT be blurred:
        const outsideBlur = vi.fn();
        (outside as unknown as {blur: () => void}).blur = outsideBlur;
        (document as unknown as {activeElement: unknown}).activeElement = outside;
        const box2 = inPage(document.createElement("div"));
        body.append(box2);
        leave(box2 as unknown as HTMLElement,vi.fn());
        expect(outsideBlur).not.toHaveBeenCalled();

        // Mock element without .blur() must not throw:
        const box3 = inPage(document.createElement("div"));
        const noBlurChild = inPage(document.createElement("button"));
        box3.append(noBlurChild);
        body.append(box3);
        (document as unknown as {activeElement: unknown}).activeElement = noBlurChild;
        expect(() => leave(box3 as unknown as HTMLElement,vi.fn())).not.toThrow();
        expect(box3.getAttribute("aria-hidden")).toBe("true");
    });

    it("ui select(): syncs aria-expanded on beforetoggle, respects preventDefault on empty list, and ignores stale toggle(closed) after rapid reopen", async () => {
        const {body} = setupDom();
        const {select} = await import("../../web/ui/molecules/select.js");
        const onclose = vi.fn();
        const picker = select([{value:"a",label:"A"},{value:"b",label:"B"}],{value:"a",label:"선택",onclose});
        body.append(inPage(picker));
        const list = (picker as unknown as {popoverTargetElement: ReturnType<typeof inPage>}).popoverTargetElement;

        // beforetoggle(open) sets aria-expanded="true" synchronously before toggle fires:
        const openBefore = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"});
        list.dispatchEvent(openBefore);
        expect(openBefore.defaultPrevented).toBe(false);
        expect(picker.getAttribute("aria-expanded")).toBe("true");

        // beforetoggle(closed) clears aria-expanded="false" synchronously without firing onclose yet:
        list.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"closed"}));
        expect(picker.getAttribute("aria-expanded")).toBe("false");
        expect(onclose).not.toHaveBeenCalled();
        list.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
        expect(onclose).toHaveBeenCalledTimes(1);

        // Rapid close + reopen: stale toggle(closed) while :popover-open is true keeps aria-expanded="true" and skips onclose:
        let isPopoverOpen = false;
        const origMatches = list.matches.bind(list);
        list.matches = (sel: string) => sel === ":popover-open" ? isPopoverOpen : origMatches(sel);
        list.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"closed"}));
        isPopoverOpen = true;
        list.dispatchEvent(Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"}));
        expect(picker.getAttribute("aria-expanded")).toBe("true");
        list.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
        expect(picker.getAttribute("aria-expanded")).toBe("true");
        expect(onclose).toHaveBeenCalledTimes(1);

        // Empty select: menu.ts prevents beforetoggle(open), aria-expanded stays "false":
        const emptyPicker = select([],{label:"빈 선택"});
        body.append(inPage(emptyPicker));
        const emptyList = (emptyPicker as unknown as {popoverTargetElement: ReturnType<typeof inPage>}).popoverTargetElement;
        const emptyBefore = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"});
        emptyList.dispatchEvent(emptyBefore);
        expect(emptyBefore.defaultPrevented).toBe(true);
        expect(emptyPicker.getAttribute("aria-expanded")).toBe("false");
    });

    it("ui toast(): focusout/pointerleave during leaving fade-out does not re-arm auto-close timer", async () => {
        vi.useFakeTimers();
        try {
            const {body} = setupDom();
            const {toast} = await import("../../web/ui/organisms/toast.js");
            const onClose = vi.fn();
            const close = toast("임시 알림",{onClose});
            const item = body.all.find(e => e.className.split(" ").includes("ui-toast"))!;
            let resolveAnim!: () => void;
            const finished = new Promise<void>(r => { resolveAnim = r; });
            (item as unknown as {getAnimations: () => unknown[]}).getAnimations = () => [
                {effect:{getTiming:() => ({iterations:1})},finished},
            ];
            close();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
            item.dispatchEvent(new Event("focusout"));
            item.dispatchEvent(new Event("pointerleave"));
            expect(vi.getTimerCount()).toBe(0);
            resolveAnim();
            await Promise.resolve();
        } finally {
            vi.useRealTimers();
        }
    });
});
