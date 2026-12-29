import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { shortcutKey } from "../../web/app/keys.js";
import { setPage } from "../../web/app/page.js";
import { askCondition, type ConditionPorts } from "../../web/automation/condition.js";
import { mount as mountEditor } from "../../web/files/editor-panel.js";
import { openFile } from "../../web/files/selection.js";
import { takeInput } from "../../web/live/input.js";
import { mountItem } from "../../web/tasks/item.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

// Here for Windows and Linux: on a Mac, Ctrl+V pastes nothing and goes to the device.
vi.mock("../../web/app/keys",async original => ({...await original<object>(),mac:false}));
vi.mock("../../web/editor",() => ({edit(_at: unknown, _path: string, text: string) { return {text:() => text,replace(next: string) { text = next; },dispose() { /* nothing is drawn */ },focus() { /* nobody types here */ }}; }}));

/** What the user typed and has not sent: it is there again as long as it can go anywhere, and holds the page only so long. */
beforeEach(() => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
});
afterEach(() => { vi.unstubAllGlobals(); });
const rest = () => new Promise<void>(done => setTimeout(done,5));
const type = (field: StandInElement, text: string) => { (field as unknown as {value: string}).value = text; (field as unknown as {oninput?(e: object): void}).oninput?.({target:field}); };
const valueOf = (field: StandInElement) => (field as unknown as {value: string}).value;

it("has the condition again that the user was typing when Escape closed the dialog", async () => {
    const about = {}, asked = (more: Partial<ConditionPorts> = {}, title = "언제 할까요?") => {
        const answer = askCondition(title,{judge:"작업",from:[],words:{name:(p: string) => p,shown:(t: string) => t,stored:(t: string) => t} as never,about,advanced() { /* not asked for */ },...more});
        const box = inPage(document.body).querySelectorAll("dialog").at(-1)!;
        return {answer,box,phrase:box.querySelectorAll("input").find(e => (e as unknown as {type?: string}).type !== "radio")!,
            async leave(how: "escape" | "cancel") {
                if (how === "escape") { box.dispatchEvent(new Event("cancel")); box.close(); } else box.querySelectorAll("button").find(b => b.textContent === "취소")!.press();
                expect(await answer).toBeUndefined();
                box.remove();
            }};
    };
    const first = asked();
    type(first.phrase,"고칠 수 있으면");
    await first.leave("escape");
    const other = asked({about:{}});
    expect(valueOf(other.phrase),"another automation").toBe("");
    await other.leave("cancel");
    const second = asked();
    expect(valueOf(second.phrase)).toBe("고칠 수 있으면");
    await second.leave("cancel");
    const third = asked();
    expect(valueOf(third.phrase),"the user threw it away").toBe("");
    await third.leave("cancel");
});

it("does not hold the page for a text about a task that was deleted", async () => {
    const task = (id: string) => ({id,project:"p",title:id,state:"doing",session:"s",steps:[],log:[],revision:1,changed:1,shown:{state:"doing"}});
    let tasks = [task("a"),task("b")];
    const listeners = new Set<(events: unknown[], gap: boolean) => void>();
    const answers: Record<string,(given: {id?: string}) => unknown> = {taskList:() => ({tasks}),taskRead:({id}) => ({task:tasks.find(t => t.id === id)}),projectList:() => ({projects:[{id:"p",name:"p"}]}),
        sessionList:() => ({sessions:[]}),boardOf:() => ({}),liveList:() => ({screens:[]}),noticeList:() => ({notices:[]})};
    const app = {open() { /* nothing */ },say() { /* nothing */ },request:async (name: string, given: object) => answers[name]?.(given) ?? {},
        onEvents(_types: string[], handle: (events: unknown[], gap: boolean) => void) { listeners.add(handle); return () => { listeners.delete(handle); }; }} as unknown as App;
    const root = new StandInElement("div"), item = mountItem(root as never,app,() => undefined), field = root.querySelectorAll("textarea")[0];
    item.setVisible(true);
    for (const id of ["a","b"]) { item.show(id); await rest(); type(field,"이건 " + id); }
    item.show("a");
    await rest();
    expect(item.dirty!()).toBe(true);
    tasks = [task("b")];
    for (const l of listeners) l([{sequence:1,at:1,type:"task.changed",project:"p"}],false);
    await new Promise(done => setTimeout(done,300));
    expect(item.dirty!(),"the text about the other one can still be sent").toBe(true);
    // The list tells about those that are not open. A project that it does not list says nothing.
    item.listed(new Set(),new Set(["q"]));
    expect(item.dirty!()).toBe(true);
    item.listed(new Set(),new Set(["p"]));
    expect(item.dirty!()).toBe(false);
    item.dispose();
});

it("asks before the editor gives up the last copy of a file that was deleted on the disk", async () => {
    const disk = new Map([["a.txt","one"],["b.txt","two"]]), at = {project:"p",checkout:"c"}, asked: string[] = [];
    let sure = false;
    const request = async (_name: string, {path}: {path: string}) => {
        const text = disk.get(path);
        if (text === undefined) throw new RequestError("file-missing","");
        return {revision:text,mode:0o644,text};
    };
    const app = {request,failed(error: unknown) { throw error; },confirm:async ({title}: {title: string}) => { asked.push(title); return sure; }} as unknown as App;
    vi.stubGlobal("window",{setTimeout:() => 0});
    setPage({app,store:{scope:() => at,project:() => undefined,session:() => undefined,on:() => () => undefined},connection:{reachable:async () => undefined}} as never);
    const root = new StandInElement("div"), panel = mountEditor(root as never,app,at), open = async (path: string) => { openFile({...at,path,from:at}); await rest(); };
    const shown = () => root.querySelector("strong")!.textContent;
    await open("a.txt");
    expect([shown(),panel.dirty!()]).toEqual(["a.txt",false]);
    disk.delete("a.txt");
    panel.setVisible(true);
    await rest();
    expect(panel.dirty!()).toBe(true);
    await open("b.txt");
    expect([shown(),asked]).toEqual(["a.txt",["디스크에 없는 파일입니다"]]);
    sure = true;
    await open("b.txt");
    expect([shown(),panel.dirty!()]).toEqual(["b.txt",false]);
    // Deleted since the editor looked last: with another file, and with another project.
    sure = false;
    disk.set("a.txt","one").delete("b.txt");
    await open("a.txt");
    expect([shown(),asked.length]).toEqual(["b.txt",3]);
    disk.set("b.txt","two");
    await open("a.txt");
    disk.delete("a.txt");
    panel.setScope!({project:"q",checkout:"d"});
    await rest();
    expect(panel.dirty!()).toBe(true);
    panel.setScope!(at);
    expect(shown()).toBe("a.txt");
    disk.set("a.txt","one");
    await rest();
    panel.setScope!({project:"q",checkout:"d"});
    await rest();
    panel.setScope!(at);
    expect([shown(),panel.dirty!()]).toEqual(["에디터",false]);
    panel.dispose();
});
it("saves with a Korean layout that names the letter on the key", async () => {
    const press = (more: object) => Object.assign(new Event("keydown",{cancelable:true}),{ctrlKey:true,metaKey:false,shiftKey:false,isComposing:false,keyCode:0,getModifierState:() => false,...more});
    const root = new StandInElement("div"), panel = mountEditor(root as never,{} as App,{project:"p",checkout:"k"}), save = press({key:"ㄴ",code:"KeyS"});
    root.dispatchEvent(save);
    expect([save.defaultPrevented,panel.dirty!()]).toEqual([true,false]);
    panel.dispose();
    const field = new StandInElement("textarea"), send = vi.fn();
    takeInput(new StandInElement("div") as never,field as never,{send,at:() => ({x:0,y:0}),picks:() => false});
    const paste = press({key:"ㅍ",code:"KeyV"});
    field.dispatchEvent(paste);
    expect([paste.defaultPrevented,send.mock.calls.length],"the browser pastes").toEqual([false,0]);
    field.dispatchEvent(press({key:"ㅊ",code:"KeyC"}));
    expect(send).toHaveBeenCalledWith({type:"key",down:true,key:"c"});
    // Without a command key the letter is what the person writes.
    expect(shortcutKey({key:"s",code:"KeyO"} as KeyboardEvent),"another layout").toBe("s");
});

it("keeps a clean open file in documents when leave() cannot check disk offline or unreadable, and saveBeside handles non-Element targets", async () => {
    const at = {project:"p",checkout:"c"};
    let mode: "ok" | "offline" | "unreadable" = "ok";
    const request = async () => {
        if (mode === "offline") throw new RequestError("offline","",undefined,{kind:"outside",action:"fileRead"});
        if (mode === "unreadable") throw new RequestError("file-unreadable","",undefined,{kind:"state",action:"fileRead"});
        return {revision:"1",mode:0o644,text:"one"};
    };
    const app = {request,failed:vi.fn(),confirm:vi.fn(async () => true)} as unknown as App;
    const docKeys: ((event: KeyboardEvent) => void)[] = [];
    const baseDoc = document as unknown as Record<string,unknown>;
    vi.stubGlobal("document",{...baseDoc,activeElement:Object.assign(new StandInElement("div"),{checkVisibility:() => true}),querySelector:() => null,
        addEventListener:(type: string, fn: (event: KeyboardEvent) => void) => { if (type === "keydown") docKeys.push(fn); }});
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",{setTimeout:() => 0,clearTimeout:() => undefined});
    setPage({app,store:{scope:() => at,project:() => undefined,session:() => undefined,on:() => () => undefined},connection:{reachable:async () => undefined}} as never);
    const root = new StandInElement("div"), panel = mountEditor(root as never,app,at);
    panel.setVisible(true);
    openFile({...at,path:"a.txt",from:at});
    await rest();
    expect(root.querySelector("strong")!.textContent).toBe("a.txt");
    // Non-Element target on Ctrl+S at document level must not throw TypeError.
    const fakeEvent = {defaultPrevented:false,ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,key:"s",code:"KeyS",target:document,preventDefault() { fakeEvent.defaultPrevented = true; }};
    expect(() => { for (const fn of docKeys) fn(fakeEvent as unknown as KeyboardEvent); }).not.toThrow();
    expect(fakeEvent.defaultPrevented).toBe(false);
    // Leave while offline: document must NOT be discarded.
    mode = "offline";
    panel.setScope!({project:"q",checkout:"d"});
    await rest();
    panel.setScope!(at);
    expect(root.querySelector("strong")!.textContent).toBe("a.txt");
    // Leave while unreadable: document must NOT be discarded either.
    mode = "unreadable";
    panel.setScope!({project:"q",checkout:"d"});
    await rest();
    panel.setScope!(at);
    expect(root.querySelector("strong")!.textContent).toBe("a.txt");
    // Once disk check succeeds, leaving discards clean document.
    mode = "ok";
    panel.setScope!({project:"q",checkout:"d"});
    await rest();
    panel.setScope!(at);
    expect(root.querySelector("strong")!.textContent).toBe("에디터");
    panel.dispose();
});
