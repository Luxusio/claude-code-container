import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveViews } from "../live/application/views.js";
import { liveFeature } from "../live/presentation/feature.js";
import { screensOf, type LiveScreen, type NoScreens } from "../live/domain/live.js";
import type { LiveSignals } from "../live/ports/live.js";

const screen = (id: string, more: Partial<LiveScreen> = {}): LiveScreen => ({id,kind:"web",title:id,address:"http://localhost/" + id,session:"s1",...more});

describe("the screens that people look at", () => {
    let links: {signals: LiveSignals; send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>}[], listed: LiveScreen[] | NoScreens, count: number;
    beforeEach(() => { vi.useFakeTimers(); links = []; listed = [screen("a")]; count = 0; });
    const views = (place: object | undefined = {}) => createLiveViews<object>({
        place:async () => place,list:async () => listed,name:(_,screen) => screen,id:() => "view" + ++count,
        connect(_place,_screen,signals) { const link = {signals,send:vi.fn(),close:vi.fn()}; links.push(link); return link; },
        later(milliseconds,run) { const timer = setTimeout(run,milliseconds); return () => clearTimeout(timer); },
        refuse:(code,message) => Object.assign(new Error(message),{code}),
    });
    async function open(all: ReturnType<typeof views>) {
        const answer = all.open("p","s1","a"), at = links.length;
        await vi.waitFor(() => expect(links).toHaveLength(at + 1));
        links[at].signals.event({type:"ready"});
        return (await answer).view;
    }

    it("lists only what belongs to the session or to the whole container", () => {
        expect(screensOf([screen("a"),screen("b",{session:"s2"}),screen("c",{session:""}),screen("d",{address:"about:blank"})],"s1").map(s => s.id)).toEqual(["a","c"]);
    });
    it("says why there is nothing to look at", async () => {
        listed = "older";
        expect(await views().list("p","s1")).toEqual({screens:[],reason:"older"});
        const local = createLiveViews<object>({place:async () => "local"} as never);
        expect(await local.list("p","s1")).toEqual({screens:[],reason:"local"});
    });
    it("says that a session has ended, and refuses only one that does not exist", async () => {
        const refs = {environment:"docker",profile:"default"}, list = vi.fn(async () => []);
        const ask = (state: string, session = "s1") => (liveFeature({list,connect:vi.fn()},vi.fn(async () => ({})) as never)({projects:{resolve:() => ({checkout:{path:"/p"}})},
            sessions:{list:async () => ({sessions:[{id:"s1",source:"ccc",state,refs}]})}} as never).actions!.liveList.run as (params: object) => Promise<unknown>)({project:"p",session});
        for (const state of ["exited","lost"]) expect(await ask(state)).toEqual({screens:[],reason:"ended"});
        await expect(ask("exited","s2")).rejects.toMatchObject({code:"not-found"});
        expect(list).not.toHaveBeenCalled();
        // Nobody knows whether it still runs, so its container is asked.
        expect(await ask("unknown")).toEqual({screens:[]});
    });
    it("does not open a screen of another session", async () => {
        listed = [screen("a",{session:"s2"})];
        await expect(views().open("p","s1","a")).rejects.toMatchObject({code:"not-found"});
        expect(links).toEqual([]);
    });
    it("repeats what the page has not confirmed, and asks for more pictures only then", async () => {
        const all = views(), id = await open(all), [{signals,send}] = links;
        signals.picture(7,{x:1},Buffer.from("abc"));
        const items = [{number:1,event:{type:"ready"}},{number:2,picture:{x:1,data:"YWJj"}}];
        expect(await all.read(id,0,0)).toEqual({items});
        expect(await all.read(id,0,0)).toEqual({items});
        expect(send).not.toHaveBeenCalled();
        const next = all.read(id,2,1000);
        expect(send.mock.calls).toEqual([[{type:"shown",frame:7}]]);
        signals.event({type:"question"});
        expect(await next).toEqual({items:[{number:3,event:{type:"question"}}]});
    });
    it("tells the first person that another one took the screen over", async () => {
        const all = views(), first = await open(all), second = await open(all);
        expect(links[0].close).toHaveBeenCalled();
        expect((await all.read(first,1,0)).items).toEqual([{number:2,event:{type:"ended",reason:"taken"}}]);
        expect(() => all.input(first,[{type:"move"}])).toThrow(expect.objectContaining({code:"ended"}));
        all.input(second,[{type:"move"}]);
        expect(links[1].send).toHaveBeenCalledWith({type:"move"});
    });
    it("lets go of a screen that sends on and on without waiting", async () => {
        const all = views(), id = await open(all), [{signals,close}] = links;
        for (let i = 0; i < 5000; i++) signals.event({type:"title"});
        const {items} = await all.read(id,0,0);
        expect(items.length).toBeLessThan(1100);
        expect(items.at(-1)).toMatchObject({event:{type:"ended",reason:"lost"}});
        expect(close).toHaveBeenCalled();
    });
    it("lets go of a screen that says too much, and not of one whose page reads it", async () => {
        const all = views(), id = await open(all), [{signals,close}] = links, text = "x".repeat(50 * 1024 * 1024);
        for (let number = 2; number < 6; number++) { signals.event({type:"title",text}); void all.read(id,number,0); }
        expect(close).not.toHaveBeenCalled();
        for (let i = 0; i < 5; i++) signals.event({type:"title",text});
        expect((await all.read(id,5,0)).items).toHaveLength(4);
        expect(close).toHaveBeenCalled();
    });
    it("lets go of a screen whose page is gone, and not while it waits", async () => {
        const all = views(), id = await open(all), waiting = all.read(id,1,10_000);
        await vi.advanceTimersByTimeAsync(9_999);
        expect(links[0].close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(await waiting).toEqual({items:[]});
        await vi.advanceTimersByTimeAsync(15_000);
        expect(links[0].close).toHaveBeenCalled();
        await expect(all.read(id,1,0)).rejects.toMatchObject({code:"ended"});
    });
    it("gives up a screen that never answers", async () => {
        const answer = expect(views().open("p","s1","a")).rejects.toMatchObject({code:"timeout"});
        await vi.advanceTimersByTimeAsync(30_000);
        await answer;
        expect(links[0].close).toHaveBeenCalled();
    });
    it("says once that the connection was lost, and closes everything with the server", async () => {
        const all = views(), id = await open(all);
        links[0].signals.closed();
        links[0].signals.closed();
        expect((await all.read(id,1,0)).items).toEqual([{number:2,event:{type:"ended",reason:"lost"}}]);
        await open(all);
        all.end();
        expect(links[1].close).toHaveBeenCalled();
    });
});
