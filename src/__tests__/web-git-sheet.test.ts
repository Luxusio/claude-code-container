import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Preview, Request } from "../git/domain/model.js";
import { RequestError } from "../../web/app/contract.js";
import { openSheet, runDirectly, type SheetHost } from "../../web/git/sheet.js";
import { input } from "../../web/ui/atoms/input.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    vi.useFakeTimers();
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("window",{setTimeout:(run: () => void, wait: number) => setTimeout(run,wait)});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** The dialog for a new branch. Every preview takes 100 ms. */
function opened(more: Partial<Preview> = {}, danger = false) {
    let name = "", changed = () => undefined as void;
    const ran: Request[] = [];
    const host = {about:"/w",preview:async () => { await new Promise(done => setTimeout(done,100)); return {ids:{},facts:{},warnings:[],...more} as unknown as Preview; },
        run:async (request: Request) => { ran.push(request); return {state:"done"}; },after:async () => undefined,failed:vi.fn()} as unknown as SheetHost;
    openSheet(host,{title:"새 브랜치",action:"만들기",danger,request:() => name ? {kind:"branch-create",name,from:"a"} : undefined,
        fields:change => { changed = change; return [input()]; }});
    const form = inPage(document.body).querySelectorAll("form")[0], go = form.querySelectorAll("button").at(-1)!;
    return {ran,write(text: string) { name = text; changed(); },/** Enter in a field presses the button that sends the form. The click reaches the form first. */
        enter() {
            form.dispatchEvent(new class extends Event { override get target() { return go as unknown as EventTarget; } }("click"));
            if (go.press()) (form as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit"));
        }};
}

it("carries out what was sent with Enter before the preview was there", async () => {
    const sheet = opened();
    sheet.write("fix");
    sheet.enter();
    expect(sheet.ran).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(sheet.ran).toEqual([{kind:"branch-create",name:"fix",from:"a"}]);
});

it("forgets that Enter if the user goes on typing", async () => {
    const sheet = opened();
    sheet.write("fix");
    sheet.enter();
    sheet.write("fix-2");
    await vi.advanceTimersByTimeAsync(400);
    expect(sheet.ran).toEqual([]);
    sheet.enter();
    await vi.advanceTimersByTimeAsync(0);
    expect(sheet.ran).toMatchObject([{name:"fix-2"}]);
});

it.each([["there is something to read first",{warnings:["w"]},false],["it sends to an address that was not shown yet",{facts:{remoteUrl:"https://example.test/a.git"}},false],["it asks for a decision",{confirm:{field:"force",message:"m"}},false],["it is refused",{blocked:{code:"x",message:"m"}},false],["it takes something away",{},true]])(
    "does not carry it out if %s",async (_title,more,danger) => {
        const sheet = opened(more as unknown as Partial<Preview>,danger);
        sheet.write("fix");
        sheet.enter();
        await vi.advanceTimersByTimeAsync(400);
        expect(sheet.ran).toEqual([]);
    });

it("waits for a closed session to end, and keeps what the user ticked meanwhile", async () => {
    const wait = {blocked:{code:"closing",message:"방금 닫은 세션"},confirm:{field:"ignored",message:"m"}} as unknown as Partial<Preview>, sheet = opened(wait,true);
    sheet.write("copy");
    await vi.advanceTimersByTimeAsync(400);
    const form = inPage(document.body).querySelectorAll("form")[0], tick = form.querySelectorAll("input").at(-1)! as unknown as HTMLInputElement;
    tick.checked = true;
    tick.onchange!({target:tick} as unknown as Event);
    await vi.advanceTimersByTimeAsync(5000);
    expect(form.querySelectorAll("input").at(-1)).toBe(tick);
    sheet.enter();
    expect(sheet.ran).toEqual([]);
    delete wait.blocked;
    await vi.advanceTimersByTimeAsync(2500);
    expect(form.querySelectorAll("input").at(-1)).toBe(tick);
    expect(form.textContent).not.toContain("방금 닫은 세션");
    sheet.enter();
    await vi.advanceTimersByTimeAsync(0);
    expect(sheet.ran).toMatchObject([{name:"copy",ignored:true}]);
});

it("defers ended() until an in-flight sheet run settles when closed mid-run, and calls done() before close() (L7 & L10)", async () => {
    const order: string[] = [];
    let finishRun!: (v: {state: "done"}) => void, rejectRun!: (e: unknown) => void;
    const makeSheet = () => {
        const host = {
            about:"/w",
            preview:async () => ({ids:{},facts:{},warnings:[]}) as unknown as Preview,
            run:() => new Promise<{state: "done"}>((ok,fail) => { finishRun = ok; rejectRun = fail; }),
            after:async () => { order.push("after"); },
            failed:vi.fn(),
        } as unknown as SheetHost;
        return openSheet(host,{
            title:"저장",action:"저장",
            request:() => ({kind:"commit",message:"m"}),
            done:() => { order.push("done"); },
            ended:() => { order.push("ended"); },
        });
    };
    // Case 1: close() called while host.run is still pending -> ended() must wait until run & after complete, and done() runs before ended().
    const s1 = makeSheet();
    await vi.advanceTimersByTimeAsync(0);
    const form1 = inPage(document.body).querySelectorAll("form").at(-1)!;
    (form1 as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit"));
    await vi.advanceTimersByTimeAsync(0);
    s1.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([]);
    finishRun({state:"done"});
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["done","after","ended"]);

    // Case 2: close() called while host.run fails with unconfirmed -> ended() still waits for rejection + after().
    order.length = 0;
    const s2 = makeSheet();
    await vi.advanceTimersByTimeAsync(0);
    const form2 = inPage(document.body).querySelectorAll("form").at(-1)!;
    (form2 as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit"));
    await vi.advanceTimersByTimeAsync(0);
    s2.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([]);
    rejectRun(new RequestError("unconfirmed","lost",undefined,{kind:"unsure"}));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["after","ended"]);
});

it("notifies started() in runDirectly right before host.run begins (M6)", async () => {
    const events: string[] = [];
    const host = {
        about:"/w",
        preview:async () => ({ids:{},facts:{},warnings:[]}) as unknown as Preview,
        run:async () => { events.push("run"); return {state:"done" as const}; },
        after:async () => { events.push("after"); },
        failed:vi.fn(),
    } as unknown as SheetHost;
    await runDirectly(host,{title:"Push",action:"Push",request:() => ({kind:"push",remote:"origin",target:"main"}),started:() => { events.push("started"); }},() => true);
    expect(events).toEqual(["started","run","after"]);
});

it("does not misreport a throwing done() as a failed run, and forwards changed-with-now after dialog closed", async () => {
    const failed = vi.fn(), lost = vi.fn(async () => false);
    const host1 = {
        about:"/w",
        preview:async () => ({ids:{},facts:{},warnings:[]}) as unknown as Preview,
        run:async () => ({state:"done" as const}),
        after:async () => undefined,
        failed,
    } as unknown as SheetHost;
    openSheet(host1,{
        title:"저장",action:"저장",
        request:() => ({kind:"commit",message:"m"}),
        done:() => { throw new Error("ui-bug"); },
        lost,
    });
    await vi.advanceTimersByTimeAsync(0);
    const form1 = inPage(document.body).querySelectorAll("form").at(-1)!;
    const rejections: unknown[] = [];
    const onUnhandled = (e: unknown) => { rejections.push(e); };
    process.once("unhandledRejection",onUnhandled);
    (form1 as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit"));
    await vi.advanceTimersByTimeAsync(0);
    process.removeListener("unhandledRejection",onUnhandled);
    expect(failed).not.toHaveBeenCalled();
    expect(lost).not.toHaveBeenCalled();

    // Closed mid-run + changed error carrying details.now -> forwards to host.failed instead of redrawing detached dialog.
    let rejectRun!: (e: unknown) => void;
    const failed2 = vi.fn();
    const host2 = {
        about:"/w",
        preview:async () => ({ids:{},facts:{},warnings:[]}) as unknown as Preview,
        run:() => new Promise<never>((_ok,fail) => { rejectRun = fail; }),
        after:async () => undefined,
        failed:failed2,
    } as unknown as SheetHost;
    const s2 = openSheet(host2,{title:"저장",action:"저장",request:() => ({kind:"commit",message:"m"})});
    await vi.advanceTimersByTimeAsync(0);
    const form2 = inPage(document.body).querySelectorAll("form").at(-1)!;
    (form2 as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit"));
    await vi.advanceTimersByTimeAsync(0);
    s2.close();
    await vi.advanceTimersByTimeAsync(0);
    rejectRun(new RequestError("changed","changed",{now:{ids:{},facts:{},warnings:[]}},{kind:"state"}));
    await vi.advanceTimersByTimeAsync(0);
    expect(failed2).toHaveBeenCalledTimes(1);
});
