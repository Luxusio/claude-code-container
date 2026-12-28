import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { askCondition, type ConditionPorts } from "../../web/automation/condition.js";
import { mountItem } from "../../web/tasks/item.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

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
