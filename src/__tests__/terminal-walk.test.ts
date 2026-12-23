// The terminal owner under any order of requests, process ends, refused ends and restarts, without a real process.
import { expect, it } from "vitest";
import { terminalSessions } from "../terminal/application/sessions.js";
import { recovered, TerminalError, type SessionRecord } from "../terminal/domain/session.js";
import { one, planned, walk, type World } from "./helpers/walk.js";

function world(): World {
    let owner!: ReturnType<typeof terminalSessions>, journal: SessionRecord[] = [], ids = 0;
    /** On the disk, so it survives every crash. */
    const used = new Set<string>();
    const running = new Map<number,{exit(code: number): void}>();
    const ending: {pid: number; end(confirmed: boolean): void}[] = [];
    // What the owner answered: which session each request opened, and which processes nobody has seen end.
    const opened = new Map<string,string>(), pids = new Map<string,number>();

    const kill = (pid: number) => new Promise<boolean>(done => {
        ending.push({pid,end:confirmed => {
            if (confirmed) running.delete(pid);
            done(confirmed);
        }});
    });
    const survivor = ({pid}: SessionRecord) => running.has(pid) ? "alive" as const : "gone" as const;
    function boot() {
        ending.length = 0;
        const earlier = journal.map(r => recovered(structuredClone(r),survivor(r)));
        owner = terminalSessions({
            id:() => "unused",
            now:() => 0,
            timeout:() => () => undefined,
            open(_command,_size,_data,exit) {
                const pid = ++ids;
                running.set(pid,{exit});
                return {pid,write() {},resize() {},pause() {},resume() {},kill:() => kill(pid)};
            },
            screen:() => { throw new Error("Nothing is printed here."); },
            reclaim:({pid}) => kill(pid),
            survivor,
            requests:used,
            changed:() => { journal = structuredClone(owner.records()); },
        },earlier);
        journal = structuredClone(owner.records());
    }
    boot();

    const listed = () => owner.list("p").sessions;
    const steps: World["steps"] = [
        draw => {
            const requestId = "r" + draw(4);
            return ["start " + requestId,() => {
                const id = "s" + ++ids;
                const s = owner.start({project:"p",client:"c",id,requestId,size:{cols:80,rows:24},label:"Shell",
                    command:{file:"sh",args:[],cwd:"/",env:{},mode:"pty"},
                    refs:{checkouts:[],cwdRef:"x",environment:"local",profile:"default",runtime:"shell"}});
                expect(opened.get(requestId) ?? s.id,"a repeated request opens nothing").toBe(s.id);
                opened.set(requestId,s.id);
                pids.set(s.id,s.pid);
            }];
        },
        draw => {
            const s = one(draw,listed());
            return s && ["stop " + s.id,() => {
                owner.claim("p",s.id,"c");
                // Refused or unconfirmed: the check looks at what is left.
                void owner.stop("p",s.id,"c").catch(() => undefined);
            }];
        },
        draw => {
            const e = one(draw,ending), confirmed = draw(3) > 0;
            return e && ["end of " + e.pid + (confirmed ? " confirmed" : " unclear"),() => {
                ending.splice(ending.indexOf(e),1);
                e.end(confirmed);
            }];
        },
        draw => {
            const pid = one(draw,[...running.keys()]);
            return pid ? ["exit of " + pid,() => {
                const {exit} = running.get(pid)!;
                running.delete(pid);
                exit(0);
            }] : undefined;
        },
        draw => {
            const s = one(draw,listed()), done = draw(2) === 1;
            return s && ["complete " + s.id,() => { owner.complete("p",s.id,done); }];
        },
        draw => {
            const s = one(draw,listed());
            return s && ["forget " + s.id,() => {
                owner.forget("p",s.id);
                pids.delete(s.id);
            }];
        },
        () => ["crash",boot],
    ];
    function check() {
        // The exit code of a process that is being ended follows with its end.
        const facts = (records: SessionRecord[]) => records.map(({exitCode: _exitCode,...r}) => r);
        expect(facts(journal),"the journal is what the owner knows").toEqual(facts(owner.records()));
        const known = new Map(listed().map(s => [s.id,s]));
        for (const [id,pid] of pids) if (running.has(pid)) {
            expect(["running","unknown"],"a process that runs is listed").toContain(known.get(id)?.state);
        }
    }
    return {steps,check,refused:error => error instanceof TerminalError};
}

it("opens each request once and loses no process in any order of events", async () => {
    await walk(world,planned(500));
},600000);
