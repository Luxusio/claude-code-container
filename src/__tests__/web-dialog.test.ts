import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { confirm, dialog } from "../../web/ui/organisms/dialog.js";
import { form } from "../../web/ui/organisms/form.js";
import { input } from "../../web/ui/atoms/input.js";
import { leaveDialog } from "../../web/ui/organisms/held.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const settle = () => new Promise(done => setTimeout(done));
function gate() {
    let open!: () => void;
    const opened = new Promise<void>(done => { open = done; });
    return {opened,open};
}
function opened(steps: {prepare?(): unknown; submit(): unknown}) {
    const result = form({title:"t",about:"",action:"go",body:[],failed:() => undefined,...steps});
    const box = inPage(document.body).querySelectorAll("dialog")[0], sent = box.querySelectorAll("form")[0];
    const cancel = box.querySelectorAll("button").find(b => b.textContent === "취소")!;
    const submit = () => { (sent as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit",{cancelable:true})); };
    return {result,box,cancel,submit};
}

it("can be closed while it prepares, and then changes nothing", async () => {
    const ready = gate(), change = vi.fn(), {result,box,cancel,submit} = opened({prepare:() => ready.opened,submit:change});
    submit();
    await settle();
    expect(box.getAttribute("closedby")).toBeNull();
    cancel.press();
    expect(await result).toBe(false);
    ready.open();
    await settle();
    expect(change).not.toHaveBeenCalled();
});

it("cannot be closed while the change is being sent", async () => {
    const sent = gate(), {result,box,cancel,submit} = opened({prepare:() => undefined,submit:() => sent.opened});
    submit();
    await settle();
    expect(box.getAttribute("closedby")).toBe("none");
    cancel.press();
    expect(box.open).toBe(true);
    sent.open();
    expect(await result).toBe(true);
});

it("begins at the safe answer of a question that destroys something, and at the title of one that comes while the user types", () => {
    const focused = (question: object) => {
        void confirm({title:"?",action:"열기",...question});
        return inPage(document.body).querySelectorAll("dialog").at(-1)!.all.filter(e => (e as unknown as {autofocus?: boolean}).autofocus).map(e => e.textContent);
    };
    expect([focused({}),focused({danger:true})]).toEqual([["열기"],["취소"]]);
    const focus = vi.spyOn(StandInElement.prototype,"focus");
    focused({danger:true});
    expect(focus).not.toHaveBeenCalled();
    focused({sudden:true});
    expect((focus.mock.contexts as StandInElement[]).map(e => e.tag)).toEqual(["h2"]);
});

it("keeps what was typed when an action leads elsewhere, and not after 취소", async () => {
    const ended = async (end: (box: StandInElement) => void) => {
        const kept = vi.fn(), done = dialog("t",() => [],{draft:() => kept}), box = inPage(document.body).querySelectorAll("dialog").at(-1)!;
        end(box);
        await done;
        return kept.mock.calls;
    };
    expect(await ended(box => { leaveDialog(box as unknown as Element); })).toEqual([[true]]);
    expect(await ended(box => { box.close(); })).toEqual([[false]]);
});

it("forwards sudden in form() and rests focus on heading even when first field is a text input", () => {
    const focus = vi.spyOn(StandInElement.prototype,"focus");
    void form({title:"갑작스런 폼",about:"",action:"확인",body:[input({value:"prefilled"})],failed:() => undefined,sudden:true});
    expect((focus.mock.contexts as StandInElement[]).map(e => e.tag)).toEqual(["h2"]);
});

it("ignores prepare() rejection after the form dialog was closed", async () => {
    let failPrepare!: (e: Error) => void;
    const failed = vi.fn(() => undefined);
    const result = form({title:"t",about:"",action:"go",body:[],prepare:() => new Promise((_,fail) => { failPrepare = fail; }),submit:vi.fn(),failed});
    const box = inPage(document.body).querySelectorAll("dialog")[0], sent = box.querySelectorAll("form")[0];
    const cancel = box.querySelectorAll("button").find(b => b.textContent === "취소")!;
    (sent as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit",{cancelable:true}));
    await settle();
    cancel.press();
    expect(await result).toBe(false);
    failPrepare(new Error("late failure"));
    await settle();
    expect(failed).not.toHaveBeenCalled();
});

it("preserves draft when closed via AbortSignal and removes the abort listener on normal close", async () => {
    const ac = new AbortController(), kept = vi.fn();
    const done = dialog("t",() => [],{signal:ac.signal,draft:() => kept});
    ac.abort();
    await done;
    expect(kept.mock.calls).toEqual([[true]]);

    const ac2 = new AbortController();
    const spy = vi.spyOn(ac2.signal,"removeEventListener");
    const done2 = dialog("t2",close => { queueMicrotask(() => close(1)); return []; },{signal:ac2.signal});
    expect(await done2).toBe(1);
    expect(spy).toHaveBeenCalledWith("abort",expect.any(Function));
});

it("suppresses focus restoration when back is explicitly null", async () => {
    const opener = new StandInElement("button");
    const focus = vi.spyOn(opener,"focus");
    (document as unknown as {activeElement: unknown}).activeElement = opener;
    const done = dialog("t",close => { queueMicrotask(() => close()); return []; },{back:null});
    await done;
    expect(focus).not.toHaveBeenCalled();
});

it("focuses text inputs, select, and autofocus placeholders after Enter in another dialog, while resting on heading for buttons or active typing (M18)", async () => {
    vi.resetModules();
    const matchSel = (el: StandInElement, sel: string): boolean => sel.split(",").map(s => s.trim()).some(part => {
        if (part === "[autofocus]") return (el as unknown as {autofocus?: boolean}).autofocus === true || el.getAttribute("autofocus") !== null;
        if (part === ".ui-select") return el.className.split(" ").includes("ui-select");
        if (part === "a[href]") return el.tag === "a" && el.getAttribute("href") !== null;
        if (part === "button:not(.ui-select)") return el.tag === "button" && !el.className.split(" ").includes("ui-select");
        if (part.startsWith("input:not(")) {
            if (el.tag !== "input") return false;
            const inner = part.slice("input:not(".length,-1).split(",").map(s => s.trim());
            for (const cond of inner) {
                if (cond === "[hidden]" && el.hidden) return false;
                const m = /^\[type=(\w+)\]$/.exec(cond);
                if (m && (el as unknown as {type?: string}).type === m[1]) return false;
            }
            return true;
        }
        const tm = /^input\[type=(\w+)\]$/.exec(part);
        if (tm) return el.tag === "input" && (el as unknown as {type?: string}).type === tm[1];
        return el.tag === part;
    });
    const wire = (root: StandInElement) => {
        for (const el of [root,...root.all]) {
            el.matches = (sel: string) => matchSel(el,sel);
            el.querySelector = (sel: string) => el.all.find(c => matchSel(c,sel)) ?? null;
        }
    };
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document,"createElement").mockImplementation((tag: string) => {
        const el = origCreate(tag) as unknown as StandInElement;
        el.matches = (sel: string) => matchSel(el,sel);
        el.querySelector = (sel: string) => el.all.find(c => matchSel(c,sel)) ?? null;
        return el as unknown as HTMLElement;
    });
    const listeners: Record<string,((e: Event) => void)[]> = {};
    vi.spyOn(document,"addEventListener").mockImplementation((type: string, fn: EventListenerOrEventListenerObject) => {
        (listeners[type] ??= []).push(fn as (e: Event) => void);
    });
    vi.stubGlobal("KeyboardEvent",class extends Event {});
    const {dialog:freshDialog,confirm:freshConfirm} = await import("../../web/ui/organisms/dialog.js");
    const {form:freshForm} = await import("../../web/ui/organisms/form.js");
    const {input:freshInput} = await import("../../web/ui/atoms/input.js");
    // Trigger initial listen() registration on this fresh module instance.
    void freshDialog("init",close => { close(); return []; });
    const fireDialogEnter = () => {
        const prevDialog = new StandInElement("dialog");
        const target = new StandInElement("input");
        target.closest = (sel: string) => sel === "dialog" ? prevDialog : null;
        const ev = Object.assign(new Event("keydown"),{key:"Enter",isComposing:false,keyCode:13});
        Object.defineProperty(ev,"target",{value:target});
        Object.setPrototypeOf(ev,KeyboardEvent.prototype);
        for (const fn of listeners.keydown ?? []) fn(ev);
    };

    // 1. After Enter in dialog (Ctrl+K), form with text input focuses the input, NOT h2.
    const focus = vi.spyOn(StandInElement.prototype,"focus");
    fireDialogEnter();
    const textInput = freshInput({value:""});
    wire(inPage(textInput));
    void freshForm({title:"프로젝트 만들기",about:"",action:"만들기",body:[textInput],failed:() => undefined});
    expect((focus.mock.contexts.at(-1) as StandInElement).tag).toBe("input");

    // 2. After Enter in dialog, form with <div autofocus> (like new-session loading) focuses the div, NOT h2.
    focus.mockClear();
    fireDialogEnter();
    const waitDiv = document.createElement("div");
    waitDiv.tabIndex = -1;
    waitDiv.setAttribute("autofocus","");
    void freshForm({title:"새 세션",about:"",action:"시작",body:[waitDiv],failed:() => undefined});
    expect((focus.mock.contexts.at(-1) as StandInElement).tag).toBe("div");

    // 3. After Enter in dialog, confirm() (<button autofocus>) rests on h2.
    focus.mockClear();
    fireDialogEnter();
    void freshConfirm({title:"삭제?",action:"삭제"});
    expect((focus.mock.contexts.at(-1) as StandInElement).tag).toBe("h2");

    // 4. After Enter in dialog, fieldless form() (<button autofocus>) rests on h2.
    focus.mockClear();
    fireDialogEnter();
    void freshForm({title:"확인",about:"",action:"실행",body:[],failed:() => undefined});
    expect((focus.mock.contexts.at(-1) as StandInElement).tag).toBe("h2");

    // 5. While actively typing in an input (wasTyping = true), form with text input still rests on h2.
    focus.mockClear();
    const activeField = new StandInElement("input");
    (activeField as unknown as {type: string}).type = "text";
    activeField.matches = (sel: string) => matchSel(activeField,sel);
    (document as unknown as {activeElement: unknown}).activeElement = activeField;
    void freshForm({title:"갑작스런 창",about:"",action:"확인",body:[freshInput()],failed:() => undefined});
    expect((focus.mock.contexts.at(-1) as StandInElement).tag).toBe("h2");
});
