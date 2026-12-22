import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { OperationRecord } from "../server/application/operations.js";
import { nativeOperations } from "../server/composition/operations.js";
import { jsonStore } from "../server/adapters/json-store.js";
import { sessionApi } from "../server/presentation/api.js";
import type { Feature } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** What the server must not lose or give away while something else goes on. Real stores and requests. The sessions are a stand-in. */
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
    for (let n = 0; n < 3; n++) await operations.run(randomUUID(),"other",write);
    write.mockClear();
    await expect(operations.run("lost","push",write)).rejects.toMatchObject({code:"unconfirmed"});
    expect(write).not.toHaveBeenCalled();
    const kept = store.read();
    expect([kept.length,kept[0].id]).toEqual([2000,"lost"]);
});

it("keeps a folder connected in which a session started while the features were asked", async () => {
    for (const name of ["app","lib"]) mkdirSync(join(home,name));
    const projects = nativeProjects(), {project:{id:project},checkout:{id:first}} = projects.open(join(home,"app"));
    const checkout = projects.connect(project,join(home,"lib")).checkouts.find(c => c.id !== first)!.id;
    const open: object[] = [], session = {id:randomUUID(),project,state:"running",refs:{runtime:"shell",checkouts:[checkout],cwdRef:checkout}};
    const sessions = {list:async () => ({sessions:open}),isStarting:() => false,vacate:(_path: string, work: () => unknown) => work()};
    const feature: Feature = {async beforeDisconnect() { open.push(session); }};
    const ports = {projects,sessions,events:createEvents(Date.now,vi.fn()),features:[feature],changed:async () => undefined};
    const api = sessionApi(ports as unknown as Parameters<typeof sessionApi>[0]);
    const folders = () => projects.list()[0].checkouts.map(c => c.id);
    const disconnect = () => api({action:"checkoutDisconnect",project,checkout});
    expect(await disconnect()).toMatchObject({status:409,body:{code:"in-use"}});
    expect(folders()).toEqual([first,checkout]);
    session.state = "exited";
    feature.beforeDisconnect = undefined;
    expect((await disconnect()).status).toBe(200);
    expect(folders()).toEqual([first]);
});
