import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Preview, Request } from "../git/domain/model.js";
import { openSheet, type SheetHost } from "../../web/git/sheet.js";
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
