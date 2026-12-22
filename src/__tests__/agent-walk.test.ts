// The coordinator under any order of requests, answers, failed saves and crashes. What it promised must hold after each step.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { answerTo, lifetime } from "../agent/domain/message.js";
import { covered, within, type CreatePermission } from "../agent/domain/permission.js";
import { active, AgentError, working, type Notice, type Provider } from "../agent/domain/session.js";
import type { Finish, TerminalRequest } from "../agent/ports/host.js";
import { one, planned, walk, type World } from "./helpers/walk.js";

beforeEach(() => { vi.useFakeTimers({toFake:["Date","setTimeout","setInterval","clearTimeout","clearInterval"]}); });
afterEach(() => { vi.useRealTimers(); });
const providers: Provider[] = ["claude","codex"], environments = ["local","docker"], modes = ["job","terminal"] as const;

function world(): World {
    vi.clearAllTimers();
    vi.setSystemTime(0);
    // The disk.
    let file = "", texts: {id: string; text: string}[] = [];
    let full = false, textsFail = false;
    const store = (fails: boolean, write: () => void) => { if (fails) throw new Error("disk full"); write(); };

    const saved = (): SavedCoordinator | undefined => file ? JSON.parse(file) : undefined;

    // The processes that survive the server, and terminals that are being opened.
    const finishes = new Map<string,Finish>();
    const terminals: {id: string; done(id: string): void; fail(error: Error): void}[] = [];

    // What CCC told someone, and so has to stay true.
    /** Sessions that run. */
    const running = new Set<string>();
    /** Everything that a request started, by the ID of the request. */
    const children = new Map<string,string>();
    const sent = new Map<string,{to: string; text: string}>();
    const limits = new Map<string,CreatePermission>();
    /** Questions without an answer, as the Inbox keeps them. */
    const questions = new Map<string,Notice>();
    /** Messages that were handed over. `certain`: the next server knows it too. */
    const taken = new Map<string,{certain: boolean}>(), offered = new Set<string>();

    let host!: ReturnType<typeof coordinator>, generation = 0;
    function boot() {
        const mine = ++generation;
        const follow = (id: string, finish: Finish) => {
            finishes.set(id,(ok,text) => { if (mine === generation) finish(ok,text); });
            return () => undefined;
        };
        finishes.clear();
        // The timers of the server that crashed. This also resets the clock.
        const now = Date.now();
        vi.clearAllTimers();
        vi.setSystemTime(now);
        terminals.length = 0;
        offered.clear();
        for (const [id,{certain}] of taken) if (!certain) taken.delete(id);
        const continuity = {
            saved:saved(),
            save:(state: SavedCoordinator) => store(full,() => { file = JSON.stringify(state); }),
            texts:{read:() => structuredClone(texts),keep:(list: typeof texts) => store(textsFail,() => { texts = structuredClone(list); })},
            resume:(id: string, _provider: Provider, finish: Finish) => follow(id,finish),
        };
        const launch: Parameters<typeof coordinator>[0] = (_key,_provider,_task,finish,id) => {
            running.add(id);
            return follow(id,finish);
        };
        host = coordinator(launch,20000,continuity,{
            place:async (_parent,wanted) => wanted ?? "local",
            terminal:({provider,parent,environment,requestId}: TerminalRequest) => new Promise((done,fail) => {
                terminals.push({id:host.open(provider,parent,environment,requestId).id,done,fail});
            })});
        vi.spyOn(host.server,"address").mockReturnValue({address:"127.0.0.1",family:"IPv4",port:1});
        host.registry.restore([...questions.values()]);
        host.registry.watch(n => { if (n.kind === "input") questions.set(n.id,n); });
        host.save();
    }
    boot();

    /** The oldest and the newest ones, so that steps meet each other. */
    const ids = () => {
        const all = host.registry.list().map(s => s.id);
        return all.length > 4 ? [...all.slice(0,2),...all.slice(-2)] : all;
    };
    const short = (id?: string) => id?.slice(0,4) ?? "user";
    const open = () => host.registry.notifications().filter(n => n.kind === "input" && n.status === "new");
    /** Whether everything has been stored that CCC could store. */
    const calm = () => !full && !textsFail;
    let count = 0, room = 0;
    let asked: {parent?: string; mode: "job" | "terminal"; request: string; own: boolean} | undefined;

    const permission = (id: string) => host.registry.list().find(s => s.id === id)!.create!;
    /** Runs a change of links or permissions. True if CCC said that it is done, so a crash must not undo it. */
    function certain(change: () => unknown) {
        try { change(); }
        catch (error) {
            if (error instanceof AgentError && ["unavailable","not-saved"].includes(error.code)) return false;
            throw error;
        }
        expect(saved()!.sessions,"a confirmed link or permission is stored").toEqual(host.registry.saved());
        return true;
    }
    function take(id: string, message: string) {
        expect(taken.has(message),"a message that was read is not delivered again").toBe(false);
        taken.set(message,{certain:!full});
        offered.delete(id + message);
    }
    /** Time passes in which nobody asks for anything. */
    function pause(ms: number) {
        vi.advanceTimersByTime(ms);
        if (!full) {
            expect(saved()!.sessions,"the stored sessions are the known ones").toEqual(host.registry.saved());
            expect(saved()!.messages,"the stored messages are the known ones").toEqual(host.registry.savedMessages());
            for (const one of taken.values()) one.certain = true;
        }
    }
    function end(id: string, how: number) {
        const s = host.registry.list().find(item => item.id === id)!, finish = finishes.get(id)!;
        finishes.delete(id);
        running.delete(id);
        if (how === 3) {
            // Its process was never started, so its request may be repeated.
            host.close(id,"never");
            for (const [request,child] of children) if (child === id) children.delete(request);
            return;
        }
        const told = !!s.parent && calm() && host.registry.connected(id,s.parent);
        finish([true,false,undefined][how],"done");
        if (told) expect(host.registry.messages(s.parent).map(m => m.id),"the parent hears that its child ended").toContain("ended:" + id);
    }

    const steps: World["steps"] = [
        draw => {
            const provider = one(draw,providers)!, environment = one(draw,environments)!;
            return ["open " + provider + " " + environment,() => { running.add(host.open(provider,undefined,environment).id); }];
        },
        draw => {
            if (!asked || draw(2)) asked = {parent:one(draw,ids()),mode:one(draw,modes)!,request:"r" + ++count,own:draw(2) === 1};
            const {parent,mode,request,own} = asked, caller = own ? parent : undefined;
            return [(caller ? "delegate " : "adopt ") + mode + " " + request + " below " + short(parent),() => {
                const ask = {provider:"codex",task:"x",mode,request}, mine = generation;
                const answer = caller ? host.registry.delegate(caller,ask) : host.registry.adopt(parent,ask);
                void answer.then(id => {
                    if (mine !== generation) return;
                    expect(children.get(request) ?? id,"a repeated request starts nothing").toBe(id);
                    children.set(request,id);
                }).catch(error => { if (!(error instanceof AgentError) && error.message !== "no container") broken = error; });
            }];
        },
        draw => {
            const t = one(draw,terminals), ok = draw(2) === 1;
            return t && ["terminal " + short(t.id) + (ok ? " opened" : " failed"),() => {
                terminals.splice(terminals.indexOf(t),1);
                if (ok) {
                    if (host.registry.list().some(s => s.id === t.id && working(s))) running.add(t.id);
                    return t.done(t.id);
                }
                host.close(t.id,"never");
                t.fail(new Error("no container"));
            }];
        },
        draw => {
            const id = one(draw,[...finishes.keys()].filter(job => running.has(job))), how = draw(4);
            return id ? ["job " + short(id) + " " + ["completed","failed","is lost","never started"][how],() => end(id,how)] : undefined;
        },
        draw => {
            const id = one(draw,ids()), lost = draw(4) === 0;
            return id ? [(lost ? "lose " : "close ") + short(id),() => {
                if (!finishes.has(id)) running.delete(id);
                host.close(id,lost ? "unknown" : "closed");
            }] : undefined;
        },
        draw => {
            const id = one(draw,ids());
            const create = {enabled:draw(2) === 1,depth:draw(4),children:draw(9),runtimes:providers,environments:environments.slice(draw(2))};
            return id ? ["permit " + short(id) + " " + JSON.stringify(create),() => {
                const before = permission(id);
                if (certain(() => host.registry.permit(id,create))) return;
                expect(covered(permission(id),create),"what the user takes back is gone at once").toBe(true);
                expect(covered(permission(id),before),"nothing more is allowed that could not be stored").toBe(true);
            }] : undefined;
        },
        draw => {
            const a = one(draw,ids()), b = one(draw,ids()), on = draw(4) > 0;
            return a && b ? [(on ? "link " : "unlink ") + short(a) + " " + short(b),() => {
                const before = host.registry.connected(a,b), stored = certain(() => host.registry.link(a,b,on));
                expect(host.registry.connected(a,b),"a link is there if it was stored, and gone at once").toBe(on && (stored || before));
                if (on) return;
                const waiting = host.registry.messages().filter(m => m.state === "queued" && [a,b].includes(m.from) && [a,b].includes(m.to));
                expect(waiting,"no message waits behind a removed link").toEqual([]);
            }] : undefined;
        },
        draw => {
            // Some senders use an ID that means something to CCC, such as that of their own question.
            const question = draw(2) ? one(draw,open()) : undefined;
            const from = question?.session ?? (draw(2) ? one(draw,ids()) : undefined);
            const to = one(draw,ids().filter(id => !from || host.registry.connected(from,id)));
            const id = question?.id ?? "m" + ++count, text = "text " + id;
            return to ? ["send " + short(id) + " from " + short(from) + " to " + short(to),() => {
                const {state} = host.registry.send(from,to,text,id);
                if (state !== "queued") return;
                sent.set(id,{to,text});
                expect(host.registry.send(from,to,text,id),"a repeated message is the same one").toEqual({id,state});
            }] : undefined;
        },
        draw => {
            const all = ids(), id = one(draw,draw(2) ? all : all.filter(a => all.some(b => a !== b && host.registry.connected(a,b))));
            return id ? ["ask by " + short(id),() => { host.registry.attention(id,"input","?" + ++count); }] : undefined;
        },
        draw => {
            const q = one(draw,open());
            return q && ["answer " + short(q.id),() => {
                try { host.registry.respond(q.id,"yes"); }
                catch (error) {
                    const refused = error instanceof AgentError && ["unavailable","inbox-full","no-channel"].includes(error.code);
                    if (refused) return;
                    throw new Error("An open question cannot be answered: " + (error as Error).message,{cause:error});
                }
                questions.delete(q.id);
                sent.set(answerTo(q.id),{to:q.session,text:"yes"});
            }];
        },
        draw => {
            const id = one(draw,ids());
            return id ? ["read " + short(id),() => {
                for (const m of host.registry.inbox(id).messages) {
                    take(id,m.id);
                    if (sent.has(m.id)) expect(m,"a message arrives as it was sent").toMatchObject({text:sent.get(m.id)!.text});
                }
            }] : undefined;
        },
        draw => {
            const id = one(draw,ids()), confirmed = draw(3) > 0;
            return id ? ["fetch " + short(id) + (confirmed ? " and confirm" : ""),() => {
                const {messages} = host.registry.inbox(id,true);
                for (const m of messages) {
                    expect(taken.has(m.id),"a message that was read is not delivered again").toBe(false);
                    if (offered.has(id + m.id)) expect(m.repeated,"a second delivery says so").toBe(true);
                    offered.add(id + m.id);
                }
                if (!confirmed) return;
                host.registry.received(id,messages.map(m => m.id));
                for (const m of messages) take(id,m.id);
            }] : undefined;
        },
        () => ["state " + (full ? "can" : "cannot") + " be stored",() => { full = !full; }],
        () => ["texts " + (textsFail ? "can" : "cannot") + " be stored",() => { textsFail = !textsFail; }],
        () => ["crash",boot],
        draw => room || draw(8) ? undefined : ["256 sessions",() => {
            room++;
            for (let i = 0; i < 256; i++) host.close(host.open("claude").id);
        }],
        () => ["a minute",() => pause(60000)],
        // Only while everything can be stored: otherwise CCC tries again every two seconds.
        draw => draw(4) || !calm() ? undefined : ["four days",() => {
            pause(lifetime + 24 * 60 * 60 * 1000);
            sent.clear();
            expect(texts,"no text outlives its time").toEqual([]);
        }],
    ];

    /** What a request answered that nobody waited for. */
    let broken: Error | undefined;
    function check() {
        if (broken) throw broken;
        const list = host.registry.list(), known = new Map(list.map(s => [s.id,s]));
        for (const s of list) {
            const above = s.parent && limits.get(s.parent);
            if (above) expect(within(s.create!,{...above,depth:above.depth + 1}),"permission above that of the parent").toEqual(s.create);
            limits.set(s.id,s.create!);
        }
        for (const id of limits.keys()) if (!known.has(id)) limits.delete(id); // CCC cannot know the limits of what it forgot
        expect(list.filter(s => s.parent && active(s)).length,"children at the same time").toBeLessThanOrEqual(8);
        for (const id of running) expect(known.get(id) && active(known.get(id)!),"a session that runs is known").toBe(true);
        for (const q of questions.values()) {
            const asker = known.get(q.session);
            if (asker && working(asker)) expect(open().some(n => n.id === q.id),"a question waits for its answer").toBe(true);
        }
        if (room) { // old ones may be forgotten now
            children.clear();
            sent.clear();
            return;
        }
        for (const id of children.values()) expect(known.has(id),"a child that was promised exists").toBe(true);
        const messages = new Map(host.registry.messages().map(m => [m.id,m]));
        for (const id of sent.keys()) {
            expect(messages.has(id),"an accepted message is known").toBe(true);
            expect(messages.get(id)!.reason,"an accepted message keeps its text").not.toBe("lost");
        }
    }
    return {steps,check,refused:error => error instanceof AgentError};
}

it("keeps every promise of a coordinator in any order of events", async () => {
    await walk(world,planned(200));
},600000);
