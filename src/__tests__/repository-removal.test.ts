// A removal of a working copy against a session that starts, and a removal that ends half way. Real Git and files.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createSessions, type SessionPorts, type StartSession } from "../server/composition/sessions.js";
import { nativeProjects } from "../project/composition/native.js";
import { client } from "./helpers/repository-client.js";
import { at, git, id, real as realGit, refusal, repository, until, useRepositoryHome } from "./helpers/repository-home.js";

useRepositoryHome();

/** The real starts and reservations. Only the process that owns the terminals is a stand-in. */
function realSessions() {
    const start = vi.fn(async () => ({refs:{environment:"local"}}));
    const owner = {call:(action: string) => action === "start" ? start() : Promise.resolve({sessions:[]})} as unknown as SessionPorts["owner"];
    return {start,sessions:createSessions({projects:nativeProjects(),owner,entry:"/ccc.js",hosted:() => undefined,host:async () => { throw new Error("no agents here"); }})};
}
const shell = (project: string, checkout: string): StartSession => ({project,checkout,environment:"local",runtime:"shell",client:id(),cols:80,rows:24,requestId:id()});

async function made({repositories,projects}: ReturnType<typeof client>) {
    const work = repository("work");
    writeFileSync(join(work,".gitignore"),"cache/\n");
    writeFileSync(join(work,"b.txt"),"two\n");
    git(work,"add",".");
    git(work,"commit","-qm","second");
    const project = projects.open(work).project.id;
    const wanted = {repository:repositories.list(project)[0].id,mode:"fork" as const,branch:"task"};
    const {checkouts:[job]} = await repositories.prepare({requestId:id(),project,repositories:[wanted]});
    const copy = (await repositories.overview(project)).folders.find(f => f.checkout === job.checkout)!.copy!;
    const clean = async () => {
        const {head,contents} = await repositories.inspect(project,copy);
        return repositories.clean({requestId:id(),project,copy,head,contents});
    };
    const codes = async () => (await repositories.inspect(project,copy)).objections.map(o => o.code);
    const rest = () => [existsSync(job.path),git(work,"branch","--format=%(refname:short)"),git(work,"worktree","list").split("\n").length,projects.list()[0].checkouts.length];
    return {work,project,job,copy,clean,codes,rest};
}
const nothing = [false,"main",1,1];
/** Replaces the Git process of a removal. `$last` is the folder. */
const breaking = (script: string) => writeFileSync(at("bin/git"),`#!/bin/sh\nfor last; do :; done\ncase " $* " in *" worktree remove "*) ${script};; esac\nexec "${realGit}" "$@"\n`);

it("starts no session in a copy that is being removed", async () => {
    const {sessions,start} = realSessions(), feature = client([],undefined,sessions), {project,job,clean,rest} = await made(feature);
    writeFileSync(at("slow-remove"),"");
    const removal = clean();
    await until(() => existsSync(at("reached")));
    expect(existsSync(job.path)).toBe(true);
    expect((await refusal(sessions.start(shell(project,job.checkout)))).code).toBe("busy");
    expect(() => sessions.reserve(project,[job.checkout])).toThrow();
    // Every other folder stays usable.
    const [main] = feature.projects.list()[0].checkouts;
    await sessions.start(shell(project,main.id));
    expect(start).toHaveBeenCalledTimes(1);
    await removal;
    expect(rest()).toEqual(nothing);
},60000);

it("does not remove a copy in which a session began after the check", async () => {
    const {sessions} = realSessions();
    let armed = false, release: (() => void) | undefined, enter = () => {};
    const outside = {get count() {
        // The last question of the check. The session starts right after it.
        if (armed) { armed = false; enter(); }
        return 0;
    }};
    const {repositories} = client([],outside,sessions), {project,job,copy,rest,codes} = await made(client([],outside,sessions));
    enter = () => { release = sessions.reserve(project,[job.checkout]); };
    const {head,contents} = await repositories.inspect(project,copy);
    armed = true;
    const clean = () => repositories.clean({requestId:id(),project,copy,head,contents});
    expect((await refusal(clean())).code).toBe("in-use");
    expect(await codes()).toEqual(["in-use"]);
    expect([existsSync(join(job.path,"a.txt")),existsSync(join(job.path,"b.txt"))]).toEqual([true,true]);
    release!();
    // Nothing was begun, so the copy is an ordinary one again.
    rmSync(join(job.path,"b.txt"));
    expect(await codes()).toEqual(["dirty"]);
    git(job.path,"checkout","-q","--","b.txt");
    await clean();
    expect(rest()).toEqual(nothing);
},60000);

it("goes on with a removal that deleted some files and then ended", async () => {
    const {job,clean,rest} = await made(client());
    breaking(`rm "$last/a.txt"; kill -9 $$`);
    expect((await refusal(clean())).code).toBe("git-failed");
    breaking("true");
    // Work that is new since then is still kept.
    writeFileSync(join(job.path,"new.txt"),"work");
    expect((await refusal(clean())).code).toBe("dirty");
    rmSync(join(job.path,"new.txt"));
    await clean();
    expect(rest()).toEqual(nothing);
},60000);

it.skipIf(process.getuid?.() === 0)("finishes a removal that Git could not finish because of a read-only folder", async () => {
    const {job,clean,codes,rest} = await made(client()), cache = join(job.path,"cache/module");
    mkdirSync(cache,{recursive:true});
    writeFileSync(join(cache,"x.go"),"x");
    chmodSync(cache,0o500);
    try {
        expect(await refusal(clean())).toMatchObject({code:"git-failed",message:expect.stringContaining("Permission denied")});
        expect(readFileSync(join(cache,"x.go"),"utf8")).toBe("x");
        expect(await codes()).toEqual(["remains"]);
    } finally { chmodSync(cache,0o700); }
    // Git's links are gone, so CCC cannot tell its files from new ones. The user deletes the rest.
    expect((await refusal(clean())).code).toBe("remains");
    rmSync(job.path,{recursive:true});
    await clean();
    expect(rest()).toEqual(nothing);
},60000);

it("also drops the registration when only the link of the folder was deleted, and never takes another folder for the rest", async () => {
    const {job,clean,codes,rest} = await made(client());
    breaking(`rm "$last/.git" "$last/a.txt"; exit 1`);
    expect((await refusal(clean())).code).toBe("git-failed");
    breaking("true");
    expect(await codes()).toEqual(["remains"]);
    rmSync(job.path,{recursive:true});
    mkdirSync(job.path);
    expect(await codes()).toEqual(["not-ours"]);
    rmSync(job.path,{recursive:true});
    await clean();
    expect(rest()).toEqual(nothing);
},60000);
