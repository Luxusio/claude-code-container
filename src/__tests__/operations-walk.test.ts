// Writes that must not happen twice, under any order of requests, failures, lost answers, full disks and servers that end.
import { expect, it } from "vitest";
import { ExtensionError } from "../extension/domain/index.js";
import { failed } from "../failure/adapters/incidents.js";
import { ServerError } from "../server/adapters/errors.js";
import { createOperations, nobodyCanTell, type Executor, type OperationRecord, type Operations } from "../server/application/operations.js";
import { operationErrors } from "../server/composition/operations.js";
import { one, planned, walk, type World } from "./helpers/walk.js";

type Refusal = {code: string; message: string; kind: string};
/** What is true about the last attempt. Undefined: nothing was tried. `unclear`: nobody saw how it ended. */
type Fact = {result: string} | {refusal: Refusal} | "unclear";
interface Server { pid: number; operations: Operations; pauses: (() => void)[] }
/** `excused`: something happened after which nobody can expect a certain answer. */
interface Ask { id: string; meaning: string; server: Server; excused: boolean }
/** Work of a feature that has not answered yet. */
interface Work { id: string; server: Server; kind: "write" | "look"; done(value?: unknown): void; fail(error: unknown): void }

const quiet = {now:() => new Date(0),number:() => "0000-0000",log() {}};
/** What the page gets to see. */
const shown = (error: unknown) => failed(error,{action:"walk",changes:true},quiet).body;
const diskFull = () => Object.assign(new Error("no space left on device"),{code:"ENOSPC"});
const refusals = [
    () => new ServerError("branch-exists","input"),
    () => new ServerError("busy","state"),
    () => new ServerError("remote-unreachable","outside"),
    () => new ExtensionError("code-of-an-extension","outside"),
];
const unclear = [() => new ServerError("closing","unsure"),() => new TypeError("defect"),diskFull];
const lookable = (id: string) => id > "r1";

function world(): World {
    let disk = "[]", full = false, hurry = false, count = 0;
    /** Ends right after somebody saw it alive. */
    let doomed: Server | undefined;
    const servers: Server[] = [], asks: Ask[] = [], works: Work[] = [];
    const facts = new Map<string,Fact>(), effects = new Map<string,string>();
    let problem: unknown;

    const recordOf = (id: string) => (JSON.parse(disk) as OperationRecord[]).find(r => r.id === id);
    const store = {update<T>(change: (records: OperationRecord[]) => T): T {
        const records = JSON.parse(disk) as OperationRecord[], result = change(records), text = JSON.stringify(records);
        if (text !== disk && full) throw diskFull();
        disk = text;
        return result;
    },dropped:new Set<string>()};
    function lives({pid}: Executor) {
        const found = servers.find(s => s.pid === pid);
        if (found && found === doomed) end(found);
        return found !== undefined;
    }
    function boot() {
        const pid = ++count, pauses: (() => void)[] = [];
        const pause = () => hurry ? Promise.resolve() : new Promise<void>(done => { pauses.push(done); });
        servers.push({pid,pauses,operations:createOperations(store,() => 0,operationErrors,{pid},lives,pause)});
    }
    function end(server: Server) {
        servers.splice(servers.indexOf(server),1);
        if (doomed === server) doomed = undefined;
        for (const list of [asks,works]) for (const item of [...list]) if (item.server === server) list.splice(list.indexOf(item as never),1);
        for (const {id,state,executor} of JSON.parse(disk) as OperationRecord[]) {
            if (state === "started" && executor?.pid === server.pid) facts.set(id,"unclear");
        }
    }
    boot();
    boot();

    function effect(id: string) {
        expect(effects.has(id),"a write of " + id + " is carried out twice").toBe(false);
        const result = "result " + ++count;
        effects.set(id,result);
        return result;
    }
    const begin = (kind: Work["kind"], id: string, server: Server) => new Promise<unknown>((done,fail) => {
        const same = works.filter(w => w.id === id);
        if (same.length) problem ??= new Error("two servers work on " + id + " at once");
        if (kind === "write") facts.set(id,"unclear");
        works.push({id,server,kind,done,fail});
    });
    /** Whoever waits for this work learns no more than it says. */
    function settle(work: Work, fact?: Fact) {
        works.splice(works.indexOf(work),1);
        if (fact) facts.set(work.id,fact);
        for (const a of asks) if (a.id === work.id && a.server === work.server) a.excused = true;
    }

    function judge(ask: Ask, value: unknown, error?: unknown) {
        const at = asks.indexOf(ask);
        if (at < 0) return; // Its server is gone, or the page did not wait.
        asks.splice(at,1);
        const {id,server} = ask, record = recordOf(id), fact = facts.get(id), answer = error === undefined ? undefined : shown(error);
        if (record && record.meaning !== ask.meaning) return void expect(answer?.code,"another meaning of " + id).toBe("conflict");
        const known = fact !== undefined && fact !== "unclear" && (record?.state !== "started" || record.executor?.pid === server.pid);
        if (known && "result" in fact) return void expect([value,answer?.code],"the answer about " + id + ", which is done").toEqual([fact.result,undefined]);
        if (known && "refusal" in fact) return void expect(answer,"the answer about " + id + ", which was refused").toMatchObject(fact.refusal);
        if (!answer) return void expect(value,id + " is reported as done").toBe(effects.get(id) ?? "nothing happened");
        if (answer.kind !== "unsure" && !answer.uncertain) {
            return void expect([answer.code,record],id + " is reported as failed").toEqual(["disk",undefined]);
        }
        expect(ask.excused || full || !lookable(id),"nobody looked what happened to " + id).toBe(true);
    }
    function watch() {
        for (const a of asks) {
            const record = recordOf(a.id), pid = record?.executor?.pid;
            const elsewhere = record?.state === "started" && pid !== a.server.pid && servers.some(s => s.pid === pid);
            if (full || elsewhere) a.excused = true;
        }
    }

    const steps: World["steps"] = [
        ...Array.from({length:3},(): World["steps"][number] => draw => {
            const server = one(draw,servers), id = "r" + draw(4), meaning = draw(6) ? "this" : "that";
            return server && ["server " + server.pid + ": " + id + " means " + meaning,() => {
                const ask: Ask = {id,meaning,server,excused:false};
                asks.push(ask);
                watch();
                const guarded = (...answer: [unknown,unknown?]) => {
                    try { judge(ask,...answer); } catch (broken) { problem ??= broken; }
                };
                const look = () => begin("look",id,server) as ReturnType<typeof nobodyCanTell>;
                server.operations.run(id,meaning,() => begin("write",id,server),lookable(id) ? look : nobodyCanTell)
                    .then(value => guarded(value),(error: unknown) => guarded(undefined,error));
            }];
        }),
        draw => {
            const work = one(draw,works.filter(w => w.kind === "write"));
            return work && ["the write of " + work.id + " succeeds",() => {
                const result = effect(work.id);
                settle(work,{result});
                work.done(result);
            }];
        },
        draw => {
            const work = one(draw,works.filter(w => w.kind === "write")), error = one(draw,refusals)!();
            return work && ["the write of " + work.id + " is refused: " + error.code,() => {
                settle(work,{refusal:{code:error.code,message:error.message,kind:error.kind}});
                work.fail(error);
            }];
        },
        draw => {
            const work = one(draw,works.filter(w => w.kind === "write")), error = one(draw,unclear)!(), happened = draw(2) === 1;
            return work && ["the write of " + work.id + (happened ? " happened" : " did not happen") + ", but says " + error.message,() => {
                if (happened) effect(work.id);
                settle(work);
                work.fail(error);
            }];
        },
        ...Array.from({length:2},(): World["steps"][number] => draw => {
            const work = one(draw,works.filter(w => w.kind === "look"));
            return work && ["a look finds what happened to " + work.id,() => {
                const result = effects.get(work.id);
                settle(work,result === undefined ? undefined : {result});
                work.done(result === undefined ? "not-done" : {result});
            }];
        }),
        draw => {
            const work = one(draw,works.filter(w => w.kind === "look")), error = one(draw,[undefined,...refusals,...unclear])?.();
            return work && ["a look cannot tell what happened to " + work.id + (error ? ": " + error.message : ""),() => {
                settle(work);
                if (error) work.fail(error);
                else work.done(undefined);
            }];
        },
        draw => {
            const ask = one(draw,asks);
            return ask && ["the answer about " + ask.id + " is lost",() => { asks.splice(asks.indexOf(ask),1); }];
        },
        draw => {
            const server = one(draw,servers), happened = draw(2) === 1;
            return server && ["server " + server.pid + " ends" + (happened ? " after its writes" : ""),() => {
                if (happened) for (const w of works) if (w.server === server && w.kind === "write") effect(w.id);
                end(server);
            }];
        },
        draw => {
            const server = one(draw,servers);
            return server && ["server " + server.pid + " ends after the next look at it",() => { doomed = server; }];
        },
        () => servers.length < 3 ? ["a server starts",boot] : undefined,
        () => ["the disk is " + (full ? "free again" : "full"),() => { full = !full; }],
        () => ["a moment passes",() => { for (const s of servers) for (const go of s.pauses.splice(0)) go(); }],
        () => ["a minute passes",async () => {
            hurry = true;
            for (const s of servers) for (const go of s.pauses.splice(0)) go();
            await new Promise(done => setImmediate(done));
            hurry = false;
            for (const {id,server} of asks) {
                expect(works.some(w => w.id === id && w.server === server),"somebody works on " + id + " or it is answered").toBe(true);
            }
        }],
    ];
    function check() {
        watch();
        if (problem) throw problem;
    }
    return {steps,check,refused:() => false};
}

it("carries out no write twice and never guesses an outcome", async () => {
    await walk(world,{...planned(500),length:60});
},600000);
