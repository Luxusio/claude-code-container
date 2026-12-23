// Which ended session makes room when the list of a project is full.
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { terminalSessions } from "../terminal/application/sessions.js";
import type { SessionRecord } from "../terminal/domain/session.js";
import type { TerminalHost } from "../terminal/ports/host.js";

const project = "p", client = "me";
function manager(earlier: SessionRecord[] = [], started = 0) {
    let clock = started;
    const exits: (() => void)[] = [];
    const host: TerminalHost = {
        id:randomUUID,
        now:() => ++clock,
        open:(_command,_size,_data,exit) => {
            exits.push(() => exit(0));
            return {pid:1,write:vi.fn(),resize:vi.fn(),pause:vi.fn(),resume:vi.fn(),kill:async () => true};
        },
        screen:() => { throw new Error("Nothing prints that much here."); },
        reclaim:async () => true,
        survivor:() => "gone",
        timeout:() => () => undefined,
        changed:vi.fn(),
        requests:{has:() => false,add() {}},
    };
    const sessions = terminalSessions(host,earlier);
    const start = (runtime = "shell") => sessions.start({project,client,size:{cols:80,rows:24},label:runtime,
        refs:{checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime},
        command:{file:"/bin/sh",args:[],cwd:"/",env:{},mode:"pty"}}).id;
    return {sessions,start,exitLast:() => exits.at(-1)!(),ids:() => sessions.list(project).sessions.map(s => s.id)};
}

it("removes the session that ended longest ago, not the one that was started first", async () => {
    const {sessions,start,exitLast,ids} = manager();
    const agent = start("claude"), shells: string[] = [];
    for (let i = 0; i < 15; i++) {
        shells.push(start());
        // Ended by the user, or by itself.
        if (i % 2) await sessions.stop(project,shells[i],client);
        else exitLast();
    }
    await sessions.stop(project,agent,client);
    const next = start();
    expect(ids()).toEqual([agent,...shells.slice(1),next]);

    // The next owner knows the order from the journal.
    const later = manager(sessions.records().map(r => r.id === next ? {...r,state:"exited" as const,endedAt:1000} : r),1000);
    const newest = later.start();
    expect(later.ids()).toEqual([agent,...shells.slice(2),next,newest]);
});

it("lets the start stand in for an end that an earlier version did not record, and never removes archived sessions", async () => {
    const {sessions,start} = manager();
    for (let i = 0; i < 16; i++) await sessions.stop(project,start(),client);
    const [first,second,...rest] = sessions.records();
    const old = [{...first,completed:true},...[second,...rest].map(({endedAt:_endedAt,...r}) => r)];
    const later = manager(old,1000), next = later.start();
    expect(later.ids()).toEqual([first.id,...rest.map(r => r.id),next]);
});
