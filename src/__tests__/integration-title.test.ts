import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { createSessions, type SessionPorts } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import { launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";

/** The real sessions and terminal owner. */
let home: string, owner: OwnerClient;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("SHELL","/bin/sh"); vi.stubEnv("CCC_PROFILE",""); owner = ownerClient({launcher}); });
afterEach(async () => { owner.close(); await stopOwner(home); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("shows what a session is about in one short line, whatever an outside service wrote", async () => {
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project.id;
    const sessions = createSessions({projects,owner,entry:"",hosted:() => undefined,host:async () => { throw new Error("unused"); }} satisfies SessionPorts);
    const start = async (title?: string, requestId = randomUUID()) => (await sessions.start({project,environment:"local",runtime:"shell",origin:"automation",client:randomUUID(),cols:80,rows:24,requestId,title}));
    const requestId = randomUUID(), first = await start("AB-1 로그인\n오류\u202e",requestId);
    expect(first.title).toBe("AB-1 로그인 오류 · Shell 1");
    expect((await start()).title).toBe("Shell 2");
    expect((await start("\u0007 ")).title).toBe("Shell 3");
    const long = (await start("😀".repeat(400))).title;
    expect([long.length < 130,long.endsWith("… · Shell 4")]).toEqual([true,true]);
    // The title of the issue has changed before the start is repeated.
    expect((await start("AB-1 다른 제목",requestId)).id).toBe(first.id);
}, 30000);
it("takes no title from the page", async () => {
    mkdirSync(join(home,"app"));
    const start = vi.fn(async () => ({})), events = createEvents(Date.now,vi.fn()), projects = nativeProjects();
    const api = sessionApi({projects,owner,sessions:{start} as never,events,changed:async () => undefined});
    const request = {project:projects.open(join(home,"app")).project.id,environment:"local",runtime:"shell",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24};
    expect(await api({action:"sessionStart",...request,title:"x"})).toMatchObject({status:500,body:{code:"bad-request"}});
    expect(start).not.toHaveBeenCalled();
    await api({action:"sessionStart",...request});
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({origin:"user"}));
});
