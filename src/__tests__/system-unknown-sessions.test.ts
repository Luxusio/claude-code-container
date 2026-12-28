import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Action, FeatureContext } from "../server/presentation/feature.js";
import { decide } from "../system/domain/update.js";
import { systemFeature } from "../system/presentation/feature.js";
import { TerminalError } from "../terminal/domain/session.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("does not take a list that nobody answered for an owner without sessions", async () => {
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), calls: string[] = [], replace = vi.fn();
    projects.open(join(home,"app"));
    let failure = new TerminalError("owner-unresponsive","");
    const owner = {call:async (name: string) => {
        calls.push(name);
        if (name === "list") throw failure;
        return {release:"1",protocol:1};
    }};
    const context = {projects,owner,sessions:{names:() => new Map()},events:createEvents(Date.now,vi.fn()),operations:nativeOperations(),services:{},origin:() => "",report:vi.fn(),
        server:{id:randomUUID(),release:"1",startedAt:0,entry:join(home,"index.js"),replace,end:vi.fn()}} as unknown as FeatureContext;
    const {actions} = systemFeature({ready:async () => ({release:"2",owner:"reachable",state:"readable"})})(context);
    const ask = (name: string, input: object = {}) => {
        const {input:schema,run} = (actions as Record<string,Action>)[name];
        return run(schema.parse(input) as never) as Promise<never>;
    };
    expect(await ask("systemState")).toMatchObject({owner:{state:"silent"}});
    await ask("systemRestart",{requestId:randomUUID()});
    // Ending the owner would delete the output of sessions that nobody could list.
    expect(calls).not.toContain("retire");
    await vi.waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    failure = new TerminalError("owner-absent","");
    expect(await ask("systemState")).toMatchObject({owner:{state:"running"},sessions:[],ended:0});
});

it("lets only the owner itself decide when its sessions are unknown and the new version cannot use it", () => {
    const ready = {release:"2",state:"readable" as const};
    expect(decide({...ready,owner:"reachable"},undefined,"1")).toEqual({go:true,replaceOwner:"no"});
    expect(decide({...ready,owner:"incompatible"},undefined,"1")).toEqual({go:true,replaceOwner:"must"});
});
