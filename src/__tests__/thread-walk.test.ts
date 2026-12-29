import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Seen } from "../board/domain/index.js";
import { threadStore } from "../thread/adapters/store.js";
import { createThreads, ThreadError, type ListedSession } from "../thread/application/index.js";
import type { Reach } from "../thread/domain/index.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { one, planned, walk, type Draw, type World } from "./helpers/walk.js";

/** Work goes to threads, and everything that can happen to them and to the main conversation happens in any order. Whatever became of the
 *  work, the main conversation takes a message about it in the end, and only one for each thing that happened. */
let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

interface Thread { title: string; talk: string; session: ListedSession; tasks: Seen["tasks"]; /** Work that nobody has heard the end of. */ owed: boolean; /** How often something happened that is news. */ facts: number; taken: number; closed?: true }
function world(): World {
    const project = "p" + randomUUID().slice(0,8), most = 3, threads: Thread[] = [], letters = new Map<string,{to: string; text: string; state: Reach}>(), errors: unknown[] = [];
    let now = 1e12, later: {at: number; run: () => void}[] = [], sessions: ListedSession[] = [], number = 0;
    const talks = new Map<string,string>();
    /** Sessions whose last turn the user began. What becomes of the work there, the user sees. */
    const byUser = new Set<string>();
    const open = (title: string, talk: string, more: Partial<ListedSession> = {}) => {
        const made: ListedSession = {id:"s" + ++number,title,source:"ccc",state:"running",createdAt:now,refs:{runtime:"claude",environment:"local",profile:"default"},...more};
        sessions.push(made); talks.set(made.id,talk);
        return made;
    };
    const lose = (session: string) => { for (const l of letters.values()) if (l.to === session && l.state === "queued") l.state = "undeliverable"; };
    const post = (to: string, text: string, id: string) => { if (sessions.find(s => s.id === to)?.state !== "running") throw new Error("ended"); if (!letters.has(id)) letters.set(id,{to,text,state:"queued"}); };
    const create = () => createThreads({store:threadStore,now:() => now,time:String,id:randomUUID,report:error => { errors.push(error); },changed() {},later:(ms,run) => { later.push({at:now + ms,run}); },
        list:() => Promise.resolve(sessions),past:() => Promise.resolve({talks:[],incomplete:false}),conversations:ids => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : [])),
        kept:{read:() => Promise.resolve({entries:[],more:false,unanswered:false})},asks:() => [],question:() => false,shown:() => [],hand:(_,_from,text) => Promise.resolve(text),
        work:(_,all) => Promise.resolve(all.map(s => ({session:s.id,project,asks:false,runs:s.state === "running",begun:true,tasks:threads.find(t => t.session.id === s.id)?.tasks ?? []}))),
        registry:() => ({prompted:() => undefined,wrote:() => undefined,askedByUser:id => byUser.has(id),awaits:() => false,mayLeaveTo:() => true,letLeaveTo() {},instruct:(to,text,id) => { post(to,text,id); },tell:(to,text,id) => { post(to,text,id); },reached:id => letters.get(id)?.state,notifications:() => []}),
        begin:({title}) => { const talk = "t" + (threads.length + 1), session = open(title,talk); threads.push({title,talk,session,tasks:[],owed:false,facts:0,taken:0}); return Promise.resolve(session.id); },
        rest:(_,id) => { const s = sessions.find(s => s.id === id)!; s.state = "exited"; lose(id); return Promise.resolve(true); },
        ask:() => Promise.reject(new Error("not here")),
        resume:(_,{session}) => { const t = threads.find(t => t.session === session)!; t.session = open(t.title,t.talk); return Promise.resolve(t.session.id); }});
    let mainSession = open("main","main"), service = create();
    service.setMain(project,mainSession.id,"claude");
    const tick = () => new Promise<void>(done => { setImmediate(done); });
    async function pass(ms: number) {
        now += ms;
        const due = later.filter(l => l.at <= now);
        later = later.filter(l => l.at > now);
        for (const {run} of due) run();
        for (let i = 0; i < 12; i++) await tick();
    }
    const at = (state: string) => ({state,since:now});
    /** The hook of the next prompt takes what waits. */
    function take() {
        for (const l of letters.values()) if (l.to === mainSession.id && l.state === "queued" && mainSession.state === "running") {
            l.state = "received";
            const about = threads.find(t => l.text.includes(JSON.stringify(t.title)));
            if (about) { about.owed = false; about.taken++; }
        }
    }
    const happened = (t: Thread) => { t.facts++; service.notice(project); };
    const live = () => threads.filter(t => t.session.state === "running" && !t.closed), of = (draw: Draw, some = live()) => one(draw,some);
    const gives = (t: Thread) => { t.owed = true; };
    const reopenMain = () => { if (mainSession.state !== "running") { mainSession = open("main","main"); service.notice(project); } };
    return {
        steps:[
            draw => { const title = "T" + draw(1000) + "-" + threads.length; return ["start " + title,async () => { const {thread} = await service.start(project,"main",{title,task:"x",tool:"claude",requestId:randomUUID()}); gives(threads.find(t => t.session.id === thread)!); }]; },
            draw => { const t = of(draw,threads.filter(t => !t.closed)); return t && ["more for " + t.title,async () => { await service.message(project,"main",t.talk,"more",randomUUID()); gives(t); }]; },
            draw => { const t = of(draw); return t && [t.title + " takes its messages and works",() => { for (const l of letters.values()) if (l.to === t.session.id && l.state === "queued") l.state = "received"; byUser.delete(t.session.id); now += 1; t.session.activity = at("working"); service.notice(project); }]; },
            draw => { const t = of(draw,live().filter(t => t.session.activity?.state === "working")); return t && [t.title + " reports",() => { now += 1; t.tasks = [{id:"t",title:"x",steps:[],result:"r" + now,shown:{state:"done"}}]; t.session.activity = at("ready"); happened(t); }]; },
            draw => { const t = of(draw,live().filter(t => t.session.activity?.state === "working")); return t && [t.title + " stops without a word",() => { now += 1; t.session.activity = at("ready"); happened(t); }]; },
            draw => { const t = of(draw,live().filter(t => t.session.activity?.state === "working")); return t && [t.title + " is stuck",() => { now += 1; t.tasks = [{id:"t",title:"x",steps:[],reason:"why " + now,shown:{state:"attention",why:"blocked"}}]; t.session.activity = at("ready"); happened(t); }]; },
            draw => { const t = of(draw); return t && ["user goes on in " + t.title,() => { now += 1; byUser.add(t.session.id); t.session.activity = at("ready"); happened(t); }]; },
            draw => { const t = of(draw); return t && ["user looks at " + t.title,() => { if (t.session.activity?.state === "ready") t.session.activity = at("idle"); }]; },
            draw => { const t = of(draw); return t && ["user closes " + t.title,() => { t.closed = true; t.session.state = "exited"; t.session.closed = now; lose(t.session.id); happened(t); }]; },
            draw => { const t = of(draw); return t && [t.title + " is restored",() => { const old = t.session; old.state = "lost"; lose(old.id); sessions = sessions.filter(s => s !== old); t.session = open(t.title,t.talk,{restored:old.id}); happened(t); }]; },
            () => ["main ends",() => { mainSession.state = "exited"; lose(mainSession.id); }],
            () => ["main opens",reopenMain],
            () => ["main takes its messages",() => { take(); service.notice(project); }],
            () => ["server starts again",() => { later = []; service = create(); service.notice(project); }],
            draw => { const ms = [4000,40_000,70_000][draw(3)]; return ["time passes " + ms,() => pass(ms)]; },
            () => ["another needs room",async () => { await service.makeRoom(project,project); }],
            () => ["everything settles",async () => {
                reopenMain();
                // Every open CLI takes what waits for it some time, and ends its turn.
                for (const t of live()) {
                    const waits = [...letters.values()].filter(l => l.to === t.session.id && l.state === "queued");
                    for (const l of waits) { l.state = "received"; byUser.delete(t.session.id); }
                    if (waits.length || !t.session.activity && t.session.restored === undefined) { now += 1; t.session.activity = at("ready"); t.facts++; }
                }
                for (let i = 0; i < 8; i++) { await pass(70_000); take(); service.notice(project); }
                for (const t of threads) if (t.owed && !(t.session.state === "running" && byUser.has(t.session.id)) && (t.closed || t.session.activity?.state !== "working")) throw new Error("Nobody told what became of the work of " + t.title);
            }],
        ],
        check() {
            if (errors.length) throw new Error("An error was reported: " + String(errors[0]));
            const state = threadStore(project).read();
            const sessionsWithWork = state.notes.flatMap(n => n.work ? [n.work.session] : []);
            expect(new Set(sessionsWithWork).size).toBe(sessionsWithWork.length);
            expect(new Set(state.notes.map(n => n.key)).size).toBe(state.notes.length);
            for (const t of threads) if (t.taken > t.facts + 1) throw new Error(t.title + " was told " + t.taken + " times, but only " + t.facts + " things happened");
        },
        refused:error => error instanceof ThreadError,
    };
}
it("tells the main conversation what became of its work, whatever happens in between",async () => { await walk(world,planned(60)); },60_000);
