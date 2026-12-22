import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { ProjectError } from "../project/domain/registry.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nobodyCanTell, type OperationRecord } from "../server/application/operations.js";
import { createSessions } from "../server/composition/sessions.js";
import { nativeOperations } from "../server/composition/operations.js";
import { jsonStore } from "../server/adapters/json-store.js";
import { sessionApi } from "../server/presentation/api.js";
import type { Feature } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** What the server must not lose or give away while something else goes on. Real stores and requests. The owner of the terminals is a stand-in. */
let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

it("never forgets a write without a known outcome, however many others follow", async () => {
    const store = jsonStore<OperationRecord[]>({file:"operations/records.json",version:1,initial:() => [],schema:z.array(z.custom<OperationRecord>())});
    const record = (id: string, state: OperationRecord["state"]): OperationRecord => ({id,meaning:"push",state,at:1});
    // One server ended in the middle of a push. Since then 2000 other requests were carried out.
    store.update(all => { all.push(record("lost","started"),...Array.from({length:2000},(_,n) => record("done-" + n,"done"))); });
    const operations = nativeOperations(), write = vi.fn(async () => "written");
    for (let n = 0; n < 3; n++) await operations.run(randomUUID(),"other",write,nobodyCanTell);
    write.mockClear();
    await expect(operations.run("lost","push",write,nobodyCanTell)).rejects.toMatchObject({code:"unconfirmed"});
    expect(write).not.toHaveBeenCalled();
    const kept = store.read();
    expect([kept.length,kept[0].id]).toEqual([2000,"lost"]);
});

it("starts no session in a folder while the features are asked whether it may go, and again once one of them refused", async () => {
    for (const name of ["app","lib"]) mkdirSync(join(home,name));
    const projects = nativeProjects(), {project:{id:project},checkout:{id:first}} = projects.open(join(home,"app"));
    const checkout = projects.connect(project,join(home,"lib")).checkouts.find(c => c.id !== first)!.id;
    const open: object[] = [], sent: string[] = [];
    let answer = () => {}, answered = Promise.resolve();
    const owner = {leftovers:() => [],async call(method: string, {id,refs}: {id?: string; refs?: object}) {
        sent.push(method);
        if (method !== "start") return {sessions:open};
        await answered;
        const session = {id,project,title:"Shell 1",state:"running",mode:"pty",refs};
        open.push(session);
        return session;
    }} as unknown as OwnerClient;
    const sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => undefined,host:async () => { throw new Error("no agents here"); }});
    const start = () => sessions.start({project,checkout,environment:"local",runtime:"shell",origin:"user",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
    let refuses = true;
    const feature: Feature = {async beforeDisconnect() {
        await expect(start()).rejects.toMatchObject({code:"in-use"});
        if (refuses) throw new ProjectError("in-use","A feature still works there.");
    }};
    const api = sessionApi({projects,owner,sessions,events:createEvents(Date.now,vi.fn()),features:[feature],changed:async () => undefined});
    const folders = () => projects.list()[0].checkouts.map(c => c.id);
    const disconnect = () => api({action:"checkoutDisconnect",project,checkout});
    expect(await disconnect()).toMatchObject({status:409,body:{code:"in-use"}});
    expect(folders()).toEqual([first,checkout]);
    expect(sent).not.toContain("start");
    // The folder stays, so it can be used again. A start that came first keeps it, although no list shows that start yet.
    refuses = false;
    answered = new Promise(resolve => { answer = resolve; });
    const earlier = start();
    await vi.waitFor(() => expect(sent).toContain("start"));
    expect(open).toEqual([]);
    expect(await disconnect()).toMatchObject({status:409,body:{code:"in-use"}});
    // Then the session in it keeps it.
    answer();
    await earlier;
    expect(await disconnect()).toMatchObject({status:409,body:{code:"in-use"}});
    expect(folders()).toEqual([first,checkout]);
    open.length = 0;
    expect((await disconnect()).status).toBe(200);
    expect(folders()).toEqual([first]);
    expect(sent.filter(method => method === "start")).toHaveLength(1);
});
