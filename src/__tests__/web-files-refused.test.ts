import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import "../../web/app/messages.js";
import { mount } from "../../web/files/editor-panel.js";
import { openFile } from "../../web/files/selection.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

vi.mock("../../web/editor",() => ({edit:(_root: HTMLElement, _path: string, text: string) => ({text:() => text,replace() {},focus() {},dispose() {}})}));
beforeEach(standInPage);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const settle = () => new Promise(done => setTimeout(done,20));

it("says in the editor which file it cannot show and offers its folder, until another file opens", async () => {
    const at = {project:"p",checkout:"c"}, asked: string[] = [];
    setPage({store:{scope:() => at,project:() => undefined,on:() => () => undefined},connection:{reachable:async () => true}} as never);
    const request = async (action: string, {path}: {path?: string}) => {
        asked.push(action);
        if (path?.endsWith(".xlsx")) throw new RequestError("file-binary","Binary files cannot be edited.");
        if (path?.endsWith(".csv")) throw new RequestError("file-binary","Only UTF-8 text files can be edited.",{encoding:true},{action:"fileRead"});
        return {revision:"1",mode:0o644,text:"안녕"};
    };
    const root = inPage(document.createElement("div")), app = {request,failed:vi.fn()}, panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    const seen = () => root.all.filter(e => (e as unknown as {className?: string}).className?.includes("ui-notice")).map(e => e.textContent).join();
    openFile({...at,path:"예산/표.xlsx",from:at});
    await settle();
    expect(seen()).toContain("‘표.xlsx’ 파일을 여기서 열지 못했습니다");
    expect(seen()).toContain("그 파일을 만든 프로그램에서 여세요");
    expect(app.failed).not.toHaveBeenCalled();
    root.all.find(e => e.tag === "button" && /열기$/.test(e.textContent) && !e.textContent.includes("목록"))!.press();
    expect(asked).toContain("folderReveal");
    openFile({...at,path:"주문.csv",from:at});
    await settle();
    expect(seen()).toContain("UTF-8이 아닌 방식(예: EUC-KR)");
    openFile({...at,path:"메모.txt",from:at});
    await settle();
    expect(seen()).toBe("");
    panel.dispose();
});

it("turns a lost verification read after fileWrite into an unconfirmed save, not offline", async () => {
    const at = {project:"p",checkout:"c"};
    setPage({store:{scope:() => at,project:() => undefined,on:() => () => undefined},connection:{reachable:async () => true}} as never);
    let current = "안녕";
    let onChange: (() => void) | undefined;
    const editorMod = await import("../../web/editor");
    vi.spyOn(editorMod,"edit").mockImplementation(((_root: HTMLElement, _path: string, text: string, changed: () => void) => {
        current = text;
        onChange = changed;
        return {text:() => current,replace(next: string) { current = next; },focus() {},dispose() {}};
    }) as never);
    const request = async (action: string) => {
        if (action === "fileRead") return {revision:"1",mode:0o644,text:"안녕"};
        throw new Error("unexpected " + action);
    };
    let doneResult: unknown;
    const rawChange = createChange({
        send:(async (action: string) => {
            if (action === "fileWrite") return {revision:"2"};
            if (action === "fileRead") throw new RequestError("offline","",undefined,{kind:"outside",action:"fileRead",about:at});
            throw new Error("unexpected " + action);
        }) as never,
        isRead:action => action === "fileRead",
        allow:async () => false,failed:vi.fn(),say:vi.fn(),tell:vi.fn(),projectName:() => undefined,
    });
    const change: App["change"] = async options => {
        const result = await rawChange(options);
        doneResult = options.done(result.value);
        return result;
    };
    const root = inPage(document.createElement("div")), app = {request,change,failed:vi.fn()}, panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    openFile({...at,path:"메모.txt",from:at});
    await settle();
    current = "바꿈";
    onChange?.();
    root.all.find(e => e.tag === "button" && e.textContent === "저장")!.press();
    await settle();
    const notices = root.all.filter(e => (e as unknown as {className?: string}).className?.includes("ui-notice")).map(e => e.textContent).join("\n");
    expect(notices).toContain("처리됐는지 확인하지 못했습니다");
    expect(notices).not.toContain("서버 연결이 끊겼습니다");
    expect(doneResult).toMatchObject({kind:"unsure",title:"저장됐는지 확인하지 못했습니다"});
    panel.dispose();
});

it("omits folder reveal action when opening failed due to offline, unknown-checkout, or folder-missing", async () => {
    const at = {project:"p",checkout:"c"};
    setPage({store:{scope:() => at,project:() => undefined,on:() => () => undefined},connection:{reachable:async () => true}} as never);
    let nextCode = "offline";
    const request = async () => { throw new RequestError(nextCode,"",{},{action:"fileRead"}); };
    const root = inPage(document.createElement("div")), app = {request,failed:vi.fn()}, panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    const buttons = () => root.all.filter(e => e.tag === "button").map(e => e.textContent);
    for (const code of ["offline","unknown-checkout","folder-missing"]) {
        nextCode = code;
        openFile({...at,path:"a.txt",from:at});
        await settle();
        expect(buttons().some(label => /탐색기|Finder|폴더 열기/.test(label)),code).toBe(false);
    }
    nextCode = "file-binary";
    openFile({...at,path:"a.xlsx",from:at});
    await settle();
    expect(buttons().some(label => /탐색기|Finder|폴더 열기/.test(label)),"file-binary").toBe(true);
    panel.dispose();
});

it("keeps a deleted file protected even after an uneditable entry takes its path, and asks before overwriting or discarding (R2 H1)", async () => {
    vi.stubGlobal("window",{setTimeout:() => 0,clearTimeout:() => undefined});
    const at = {project:"p",checkout:"c"};
    let mode: "ok" | "missing" | "link" | "different" = "ok";
    const confirmed: {title: string; action: string}[] = [];
    setPage({store:{scope:() => at,project:() => ({id:"p",name:"가게",checkouts:[{id:"c",path:"/w/shop",state:"ready"}]}),on:() => () => undefined},connection:{reachable:async () => true}} as never);
    const request = async (_action: string, {path}: {path?: string}) => {
        if (path === "b.txt") return {revision:"b1",mode:0o644,text:"other"};
        if (mode === "missing") throw new RequestError("file-missing","",undefined,{kind:"state",action:"fileRead"});
        if (mode === "link") throw new RequestError("file-link","",undefined,{kind:"state",action:"fileRead"});
        if (mode === "different") return {revision:"r2",mode:0o644,text:"brand new"};
        return {revision:"r1",mode:0o644,text:"original"};
    };
    const root = inPage(document.createElement("div"));
    const app = {request,failed:vi.fn(),confirm:vi.fn(async (q: {title: string; action: string}) => { confirmed.push({title:q.title,action:q.action}); return false; })};
    const panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    panel.setVisible(true);
    openFile({...at,path:"a.txt",from:at});
    await settle();
    expect(panel.dirty!()).toBe(false);

    // Delete file on disk -> dirty becomes true.
    mode = "missing";
    panel.setVisible(true);
    await settle();
    expect(panel.dirty!()).toBe(true);

    // Replace deleted path with a symlink -> file-link clears outside=null, but lost keeps dirty() true and warns!
    mode = "link";
    panel.setVisible(true);
    await settle();
    expect(panel.dirty!()).toBe(true);
    const notices = () => root.all.filter(e => (e as unknown as {className?: string}).className?.includes("ui-notice")).map(e => e.textContent).join("\n");
    expect(notices()).toContain("에디터에만 남아 있습니다");
    expect(notices()).toContain("링크");

    // Trying to open b.txt MUST ask before discarding the last copy.
    openFile({...at,path:"b.txt",from:at});
    await settle();
    expect(confirmed).toEqual([{title:"디스크에 이 내용이 없습니다",action:"내용을 버리고 열기"}]);
    expect(root.querySelector("strong")!.textContent).toBe("a.txt");

    // If disk later becomes a different readable text, editor must NOT silently overwrite; it shows conflict instead.
    mode = "different";
    panel.setVisible(true);
    await settle();
    expect(notices()).toContain("다른 프로그램이 이 파일을 바꿨습니다");

    // If disk returns to matching text, lost clears and dirty becomes false again.
    mode = "ok";
    panel.setVisible(true);
    await settle();
    expect(panel.dirty!()).toBe(false);
    panel.dispose();
});

it("disambiguates detached unsaved notices with folder path and ordinal across repeated disconnect/reconnect (R2 L10)", async () => {
    vi.stubGlobal("window",{setTimeout:() => 0,clearTimeout:() => undefined});
    let checkouts = [{id:"c1",path:"/w/main",state:"ready"},{id:"c2",path:"/w/second",state:"ready"}];
    let scope = {project:"p",checkout:"c2"};
    const listeners = new Set<() => void>();
    setPage({store:{scope:() => scope,project:(id: string) => id === "p" ? {id:"p",name:"가게",checkouts} : undefined,on:(fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); }},connection:{reachable:async () => true}} as never);
    const texts = new Map<string,{text: string; onChange?: () => void}>();
    const editorMod = await import("../../web/editor");
    vi.spyOn(editorMod,"edit").mockImplementation(((_root: HTMLElement, path: string, text: string, changed: () => void) => {
        const entry = {text,onChange:changed};
        const key = scope.checkout + ":" + path;
        texts.set(key,entry);
        return {text:() => entry.text,replace(next: string) { entry.text = next; },focus() {},dispose() {},setReadOnly() {}};
    }) as never);
    const request = async () => ({revision:"1",mode:0o644,text:"base"});
    const root = inPage(document.createElement("div"));
    const panel = mount(root as unknown as HTMLElement,{request,failed:vi.fn(),confirm:vi.fn(async () => false)} as unknown as App,scope);
    openFile({...scope,path:"a.txt",from:scope});
    await vi.waitFor(() => expect(texts.has("c2:a.txt")).toBe(true));
    texts.get("c2:a.txt")!.text = "draft 1";
    texts.get("c2:a.txt")!.onChange!();
    // Disconnect c2, reconnect as c3 at the same path /w/second, edit a.txt again, then disconnect c3.
    checkouts = [{id:"c1",path:"/w/main",state:"ready"},{id:"c3",path:"/w/second",state:"ready"}];
    scope = {project:"p",checkout:"c3"};
    panel.setScope!(scope);
    for (const fn of listeners) fn();
    openFile({...scope,path:"a.txt",from:scope});
    await vi.waitFor(() => expect(texts.has("c3:a.txt")).toBe(true));
    texts.get("c3:a.txt")!.text = "draft 2";
    texts.get("c3:a.txt")!.onChange!();
    checkouts = [{id:"c1",path:"/w/main",state:"ready"}];
    scope = {project:"p",checkout:"c1"};
    panel.setScope!(scope);
    for (const fn of listeners) fn();
    await settle();
    const notices = root.all.filter(e => (e as unknown as {className?: string}).className?.includes("ui-notice")).map(e => e.textContent);
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain("(1/2)");
    expect(notices[0]).toContain("/w/second");
    expect(notices[1]).toContain("(2/2)");
    expect(notices[1]).toContain("/w/second");
    expect(panel.unsaved!()).toEqual(["a.txt (/w/second)","a.txt (/w/second)"]);
    panel.dispose();
});

it("offers 다시 시도 on busy fileRead/fileWrite and handles Ctrl+S from the editor dock tab (R4 L13 & L15)", async () => {
    vi.stubGlobal("window",{setTimeout:() => 0,clearTimeout:() => undefined});
    vi.stubGlobal("Element",StandInElement);
    const at = {project:"p",checkout:"c"};
    const listeners = new Map<string,Set<(e: unknown) => void>>();
    const origAdd = document.addEventListener?.bind(document);
    Object.assign(document,{
        addEventListener(type: string, fn: (e: unknown) => void) {
            const set = listeners.get(type) ?? new Set();
            set.add(fn);
            listeners.set(type,set);
            origAdd?.(type,fn);
        },
        removeEventListener(type: string, fn: (e: unknown) => void) { listeners.get(type)?.delete(fn); },
        querySelector:() => null,
    });
    setPage({store:{scope:() => at,project:() => undefined,on:() => () => undefined},connection:{reachable:async () => true}} as never);
    let readBusy = true, writeBusy = true, writes = 0, current = "처음", onChange: (() => void) | undefined;
    const editorMod = await import("../../web/editor");
    vi.spyOn(editorMod,"edit").mockImplementation(((_root: HTMLElement, _path: string, text: string, changed: () => void) => {
        current = text;
        onChange = changed;
        return {text:() => current,replace(next: string) { current = next; },focus() {},dispose() {}};
    }) as never);
    const request = async (action: string, params?: Record<string,unknown>) => {
        if (action === "fileRead") {
            if (readBusy) throw new RequestError("busy","locked",undefined,{kind:"state",action:"fileRead"});
            return params?.known === "1" ? {revision:"1",mode:0o644} : {revision:"1",mode:0o644,text:"처음"};
        }
        throw new Error("unexpected " + action);
    };
    const change: App["change"] = async ({run}) => ({value:await run((async (action: string, params?: Record<string,unknown>) => {
        if (action === "fileWrite") {
            writes++;
            if (writeBusy) throw new RequestError("busy","locked",undefined,{kind:"state",action:"fileWrite"});
            return {revision:"2"};
        }
        return request(action,params);
    }) as never),told:false});
    const root = inPage(document.createElement("div")), app = {request,change,failed:vi.fn()}, panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    panel.setVisible(true);

    // R4 L15: busy on fileRead shows 다시 시도 button.
    openFile({...at,path:"locked.txt",from:at});
    await settle();
    expect(root.all.some(e => e.tag === "button" && e.textContent === "다시 시도")).toBe(true);
    readBusy = false;
    root.all.find(e => e.tag === "button" && e.textContent === "다시 시도")!.press();
    await settle();

    // R4 L13: Ctrl+S with target on editor dock tab saves; on git dock tab does NOT save.
    current = "바꿈";
    onChange?.();
    const mkTab = (tabId: string) => {
        const inner = Object.assign(document.createElement("div"),{dataset:{tab:tabId}});
        const tab = Object.assign(document.createElement("div"),{className:"dv-tab",checkVisibility:() => true});
        tab.closest = (sel: string) => sel === ".dv-tab" ? tab : null;
        tab.querySelector = (sel: string) => sel === `[data-tab="${tabId}"]` ? inner : null;
        return tab;
    };
    const gitTab = mkTab("git"), editorTab = mkTab("editor");
    let prevented = false;
    const fireSave = (target: unknown) => {
        prevented = false;
        Object.assign(document,{activeElement:target});
        const ev = {key:"s",code:"KeyS",ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,defaultPrevented:false,isComposing:false,target,preventDefault() { prevented = true; this.defaultPrevented = true; }};
        for (const fn of listeners.get("keydown") ?? []) fn(ev);
    };
    fireSave(gitTab);
    await settle();
    expect([prevented,writes]).toEqual([false,0]);
    fireSave(editorTab);
    await settle();
    expect([prevented,writes]).toEqual([true,1]);
    // R4 L15: busy on fileWrite also shows 다시 시도 button!
    expect(root.all.some(e => e.tag === "button" && e.textContent === "다시 시도")).toBe(true);
    writeBusy = false;
    root.all.find(e => e.tag === "button" && e.textContent === "다시 시도")!.press();
    await settle();
    expect(writes).toBe(2);
    panel.dispose();
});
