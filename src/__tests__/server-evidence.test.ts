import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { nativeProjects } from "../project/composition/native.js";
import { ProjectError } from "../project/domain/registry.js";
import { createEvents } from "../server/application/events.js";
import { nobodyCanTell, type OperationRecord } from "../server/application/operations.js";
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
    for (let n = 0; n < 3; n++) await operations.run(randomUUID(),"other",write,nobodyCanTell);
    write.mockClear();
    await expect(operations.run("lost","push",write,nobodyCanTell)).rejects.toMatchObject({code:"unconfirmed"});
    expect(write).not.toHaveBeenCalled();
    const kept = store.read();
    expect([kept.length,kept[0].id]).toEqual([2000,"lost"]);
});

it("keeps sessions from starting in a folder from the first look until it is disconnected", async () => {
    for (const name of ["app","lib"]) mkdirSync(join(home,name));
    const projects = nativeProjects(), {project:{id:project},checkout:{id:first}} = projects.open(join(home,"app"));
    const checkout = projects.connect(project,join(home,"lib")).checkouts.find(c => c.id !== first)!.id;
    const folders = () => projects.list()[0].checkouts.map(c => c.id);
    const steps: string[] = [];
    // A held folder starts no session: messages-folders.test.ts shows that with the real sessions.
    const sessions = {
        async list() { steps.push("look"); return {sessions:[]}; },
        hold(...of: string[]) {
            expect(of).toEqual([project,checkout]);
            steps.push("hold");
            return () => { steps.push(folders().includes(checkout) ? "release connected" : "release disconnected"); };
        },
    };
    const feature: Feature = {async beforeDisconnect() { steps.push("ask"); throw new ProjectError("in-use","A command runs there."); }};
    const ports = {projects,sessions,events:createEvents(Date.now,vi.fn()),features:[feature],changed:async () => undefined};
    const api = sessionApi(ports as unknown as Parameters<typeof sessionApi>[0]);
    const disconnect = () => api({action:"checkoutDisconnect",project,checkout});
    expect(await disconnect()).toMatchObject({status:409,body:{code:"in-use"}});
    expect(steps.splice(0)).toEqual(["hold","look","ask","release connected"]);
    feature.beforeDisconnect = async () => { steps.push("ask"); };
    expect((await disconnect()).status).toBe(200);
    expect(steps).toEqual(["hold","look","ask","release disconnected"]);
    expect(folders()).toEqual([first]);
});
