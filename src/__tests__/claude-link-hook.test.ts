// The part of CCC that runs inside of Claude Code, with a stand-in for Claude Code and for the CCC server.
import { expect, it, vi } from "vitest";

type Handler = ($: unknown, e: Record<string,unknown>, next: (e: unknown) => unknown) => Promise<unknown>;
// Claude Code compiles it, with types that only it has.
const path = "../../scripts/claude-link/hooks/register.ts";
async function claude() {
    const {register} = await import(path) as {register(on: (name: string, run: Handler) => void): void};
    const handlers = new Map<string,Handler>(), sent: {path: string; data: Record<string,unknown>}[] = [], orders: object[] = [], abort = vi.fn(() => Promise.resolve());
    let tick = () => Promise.resolve(), away = false, entered: (value: object) => void = () => undefined;
    const $ = {env:{get:(name: string) => Promise.resolve(name)},turn:{abort},clock:{every:(_ms: number, run: () => Promise<void>) => { tick = run; }},
        prompt:{submit:() => new Promise(done => { entered = done; })},
        http:{fetch:(url: string, {body}: {body: string}) => {
            const path = url.split("/link/")[1];
            if (away) return Promise.reject(new Error("away"));
            sent.push({path,data:JSON.parse(body) as Record<string,unknown>});
            return Promise.resolve({status:200,text:JSON.stringify(path === "next" ? orders.shift() ?? {op:"none"} : {})});
        }}};
    register((name,run) => { handlers.set(name,run); });
    const event = (name: string, e = {}) => handlers.get(name)!($,e,() => undefined);
    await event("session.start");
    return {sent,abort,event,tick:() => tick(),order:(o: object) => { orders.push(o); },enter:() => { entered({}); },away(is: boolean) { away = is; }};
}
const prompt = {op:"prompt",ids:["m1"],text:"일",asUser:true};

it("reports the end of a turn again before it asks for the next message", async () => {
    const c = await claude();
    await c.event("turn.start",{turnId:"t1"});
    c.away(true); await c.event("turn.complete",{turnId:"t1",answer:"답",reason:"answer"}); await c.tick();
    c.away(false); await c.tick();
    expect(c.sent).toEqual([{path:"ended",data:{turn:"t1",answer:"답",reason:"answer"}},{path:"next",data:{busy:false}}]);
    await c.tick(); expect(c.sent.filter(s => s.path === "ended")).toHaveLength(1);
});

it("stops a turn that the user stopped before it began, and only that one", async () => {
    const c = await claude();
    c.order(prompt); c.order({op:"stop"}); await c.tick(); await c.tick();
    expect(c.abort).not.toHaveBeenCalled(); c.enter();
    await c.event("turn.start",{turnId:"t1"}); expect(c.abort).toHaveBeenCalledWith({turnId:"t1"});
    await c.event("turn.complete",{turnId:"t1",answer:"",reason:"aborted"}); await c.event("turn.start",{turnId:"t2"});
    expect(c.abort).toHaveBeenCalledTimes(1);
});
