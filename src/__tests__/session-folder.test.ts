import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { emptyContainer, retryEarlier } from "../credentials/adapters/session-folder.js";
import { folderContainer } from "./helpers/login-container.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// What an earlier CCC left in a container: a private folder per session with links into the profile. The scripts run with the shell of this computer.
// These scripts run in a Linux container. Windows has neither their shell nor their programs.
const inContainer = it.skipIf(process.platform === "win32");
let home: string, box: ReturnType<typeof folderContainer>;
beforeEach(() => { home = temporaryHome(); box = folderContainer(join(home,"box")); });
afterEach(() => { rmSync(home,{recursive:true,force:true}); });
/** Where work of a session goes whose own name is taken. */
const second = (session: string) => join("ccc-kept",session.split(".ccc-session-")[1]);
const retry = (container = box) => container.runner.spawnSync(["exec","c","/bin/sh","-c",retryEarlier],{encoding:"utf8"});

/** The folder of a session of Claude that is over. */
function earlier(n: number, container = box) {
    const session = container.path("/home/ccc/.ccc-session-00000000-0000-4000-8000-00000000000" + n), profile = container.path("/home/ccc/.claude");
    mkdirSync(session);
    mkdirSync(join(profile,"projects"),{recursive:true});
    symlinkSync(join(profile,"projects"),join(session,"projects"));
    return {session,profile};
}

/** Every file below a folder with its text, without copies that are not complete. */
function filesOf(root: string, name = ""): Record<string, string> {
    return Object.assign({},...readdirSync(join(root,name),{withFileTypes:true}).filter(e => !e.name.startsWith(".ccc-keep-") && !e.isSymbolicLink())
        .filter(e => e.isDirectory() || e.isFile()).map(e => e.isDirectory() ? filesOf(root,join(name,e.name)) : {[join(name,e.name)]:readFileSync(join(root,name,e.name),"utf8")}));
}

inContainer("mixes no work of sessions in several containers that share a profile, also after a copy was broken off", () => {
    const one = folderContainer(join(home,"one")), two = folderContainer(join(home,"two")), profile = join(home,"profile");
    const ids = ["1","2"].map(n => "/home/ccc/.ccc-session-00000000-0000-4000-8000-00000000000" + n);
    mkdirSync(join(profile,"projects"),{recursive:true});
    for (const [n,container] of [one,two].entries()) {
        mkdirSync(join(container.path(ids[n]),"work-" + n),{recursive:true});
        writeFileSync(join(container.path(ids[n]),"work-" + n,"file"),"of " + n);
        symlinkSync(join(profile,"projects"),join(container.path(ids[n]),"projects"));
    }
    // The other session is in the middle of its copy. Earlier copies of this one were broken off, one of them by an earlier CCC,
    // and a process with its number runs again.
    const [mine,other] = ids.map(id => join(profile,".ccc-keep-" + id.split(".ccc-session-")[1]));
    for (const place of [mine,mine + "-" + process.pid,other]) { mkdirSync(place); writeFileSync(join(place,"file"),"part"); }
    expect(retry(one)).toMatchObject({status:0,stdout:""});
    expect(readdirSync(profile).sort()).toEqual([other.slice(profile.length + 1),"projects","work-0"]);
    expect(readdirSync(join(profile,"work-0"))).toEqual(["file"]);
    expect(readFileSync(join(profile,"work-0/file"),"utf8")).toBe("of 0");
    expect(readFileSync(join(other,"file"),"utf8")).toBe("part");
    expect(retry(two)).toMatchObject({status:0,stdout:""});
    expect(readdirSync(join(profile,"work-1"))).toEqual(["file"]);
    expect(readFileSync(join(profile,"work-1/file"),"utf8")).toBe("of 1");
    expect(readdirSync(profile).sort()).toEqual(["projects","work-0","work-1"]);
});

inContainer("loses no work if nobody reads what the cleanup prints", async () => {
    const {session,profile} = earlier(1);
    for (const name of ["a.md","b.md","c.md"]) { writeFileSync(join(session,name),"mine"); writeFileSync(join(profile,name),"other"); }
    const run = box.runner.spawn(["exec","c","/bin/sh","-c",retryEarlier],{stdio:["ignore","pipe","inherit"]});
    run.stdout!.destroy();
    await once(run,"exit");
    expect([existsSync(session),readdirSync(join(profile,second(session))).sort()]).toEqual([false,["a.md","b.md","c.md"]]);
});

inContainer("has the source or the finished copy after an interruption at any step", async () => {
    const work = {"new/deep/a":"a","taken/c":"mine","settings.json":"mine","tool/notes.md":"of a process"};
    /** Ends the shell after the change with this number. 0: never. Returns how many there were. */
    async function interrupted(at: number) {
        const root = join(home,"step-" + at), container = folderContainer(root), count = join(root,"count");
        const {session,profile} = earlier(1,container), folder = "/home/ccc/" + basename(session);
        // Every program that changes something. Nothing changes between them. It gives back the lock of the shell first:
        // it lives a moment longer than the shell that it kills, and the next attempt leaves a locked folder alone.
        const counted = ["cp","mv","rm","mkdir","chmod"].reduce((text,name) => {
            writeFileSync(join(root,name),`#!/bin/sh\n/bin/${name} "$@"; s=$?\nread -r n <"${count}"; n=$((n + 1)); echo "$n" >"${count}"\n`
                + `if [ "$n" = ${at} ]; then exec 9<&-; kill -9 $PPID; sleep 0.2; fi\nexit $s\n`,{mode:0o700});
            return text.replaceAll(new RegExp(`/bin/${name}(?= )`,"g"),join(root,name));
        },retryEarlier);
        for (const [name,text] of Object.entries(work)) { mkdirSync(join(session,name,".."),{recursive:true}); writeFileSync(join(session,name),text); }
        execFileSync("/usr/bin/mkfifo",[join(session,"tool/control")]);
        writeFileSync(join(session,".credentials.json"),"login");
        mkdirSync(join(profile,"taken"));
        for (const name of ["taken/c","settings.json"]) writeFileSync(join(profile,name),"other");
        writeFileSync(count,"0\n");
        const run = (script: string) => once(container.runner.spawn(["exec","c","/bin/sh","-c",script],{stdio:"ignore"}),"exit");
        await run(counted);
        const now = existsSync(session) ? filesOf(session) : {}, there = filesOf(profile);
        for (const [name,text] of Object.entries(work)) {
            const copies = [name,join(second(session),name),join("ccc-kept/latest",name)].map(place => there[place]);
            expect([now[name],...copies],`${name} at ${at}`).toContain(text);
        }
        // The next attempt does the rest. It leaves a folder alone that somebody works on, and the program that ended the shell holds it a moment longer.
        await run(`if [ -d ${folder} ]; then /usr/bin/flock ${folder} /bin/true; fi; ` + retryEarlier);
        expect(filesOf(profile),`profile at ${at}`).toEqual({"new/deep/a":"a","taken/c":"other",[join(second(session),"taken/c")]:"mine",[join(second(session),"tool/notes.md")]:"of a process",
            "settings.json":"other","ccc-kept/latest/settings.json":"mine"});
        expect(readdirSync(profile).filter(name => name.startsWith(".")),`incomplete at ${at}`).toEqual([]);
        expect(readdirSync(container.path("/home/ccc")),`home at ${at}`).toEqual([".claude"]);
        return Number(readFileSync(count,"utf8"));
    }
    const steps = await interrupted(0);
    expect(steps).toBeGreaterThan(15);
    for (let first = 1; first <= steps; first += 10) {
        await Promise.all(Array.from({length:Math.min(10,steps - first + 1)},(_,i) => interrupted(first + i)));
    }
});

inContainer("keeps of a file that the CLI wrote again and again only the newest version", () => {
    const sessions = [1,2,3,4].map(n => earlier(n)), {profile} = sessions[0], kept = join(profile,"ccc-kept/latest/settings.json");
    writeFileSync(join(profile,"settings.json"),"profile");
    for (const [i,[text,time]] of ([["first",1000],["third",3000],["second",2000],["profile",4000]] as const).entries()) {
        const file = join(sessions[i].session,"settings.json");
        writeFileSync(file,text);
        utimesSync(file,time,time);
    }
    expect(retry().stdout).toBe((kept + "\n").repeat(2));
    expect([readdirSync(join(profile,"ccc-kept")),readFileSync(kept,"utf8")]).toEqual([["latest"],"third"]);
});

inContainer("keeps a folder in which a process had a socket, but not under its own name", () => {
    const {session,profile} = earlier(1);
    mkdirSync(join(session,"tool"));
    writeFileSync(join(session,"tool/notes.md"),"mine");
    execFileSync("/usr/bin/mkfifo",[join(session,"tool/control"),join(session,"pipe")]);
    retry();
    expect(filesOf(profile)).toEqual({[join(second(session),"tool/notes.md")]:"mine"});
    expect(existsSync(session)).toBe(false);
});

inContainer("removes nothing of a folder that it does not recognize, except its login", () => {
    const session = box.path("/home/ccc/.ccc-session-1");
    mkdirSync(session);
    for (const name of ["notes.md","auth.json"]) writeFileSync(join(session,name),name);
    expect(retry().stdout.trim()).toBe(box.path("/home/ccc/ccc-kept/1"));
    expect(filesOf(box.path("/home/ccc"))).toEqual({"ccc-kept/1/notes.md":"notes.md"});
});

inContainer("removes a login that an Antigravity CLI saved itself", () => {
    const at = box.path("/home/ccc/.ccc-mac-one/home/.gemini"), written = ["oauth_creds.json","google_accounts.json",".credentials.json","antigravity-cli/.token","antigravity-cli/antigravity-oauth-token"];
    mkdirSync(join(at,"antigravity-cli"),{recursive:true});
    for (const name of written) writeFileSync(join(at,name),"secret");
    retry();
    expect(readdirSync(at,{recursive:true})).toEqual(["antigravity-cli"]);
});

inContainer("moves what a container keeps per account into the profile before the container is removed", () => {
    const store = (name: string) => box.path("/home/ccc/.ccc-mac-" + name);
    for (const folder of ["conversations","brain"]) mkdirSync(join(store("one"),folder),{recursive:true});
    writeFileSync(join(store("one"),"conversations/1"),"turn");
    mkdirSync(join(store("empty"),"projects"),{recursive:true});
    for (let i = 0; i < 2; i++) {
        box.runner.spawnSync(["exec","c","/bin/sh","-c",emptyContainer,"x","day-container"]);
        expect(filesOf(box.path("/home/ccc"))).toEqual({".gemini/ccc-kept/day-container/account-one/conversations/1":"turn"});
        expect(readdirSync(box.path("/home/ccc"))).toEqual([".gemini"]);
    }
});

inContainer("moves the home of an Antigravity account without its logins, sockets and links to the profile", () => {
    const at = box.path("/home/ccc/.ccc-mac-one/home"), cli = join(at,".gemini/antigravity-cli"), gemini = box.path("/home/ccc/.gemini");
    mkdirSync(cli,{recursive:true}); mkdirSync(join(at,"app/run"),{recursive:true}); mkdirSync(box.path("/home/ccc/.ccc-mac-one/conversations"));
    mkdirSync(gemini); writeFileSync(join(gemini,"GEMINI.md"),"profile"); symlinkSync(join(gemini,"GEMINI.md"),join(at,".gemini/GEMINI.md"));
    symlinkSync("main.go",join(at,"app/own-link"));
    for (const file of ["antigravity-oauth-token","oauth_creds.json","settings.json"]) writeFileSync(join(cli,file),file);
    writeFileSync(join(at,"app/main.go"),"code");
    execFileSync("/usr/bin/mkfifo",[join(at,"app/run/control")]);
    box.runner.spawnSync(["exec","c","/bin/sh","-c",emptyContainer,"x","day-container"]);
    const kept = join(gemini,"ccc-kept/day-container/account-one/home");
    expect(readdirSync(kept,{recursive:true,encoding:"utf8"}).sort()).toEqual([".gemini",".gemini/antigravity-cli",
        ".gemini/antigravity-cli/settings.json","app","app/main.go","app/own-link","app/run"]);
    expect(existsSync(box.path("/home/ccc/.ccc-mac-one"))).toBe(false);
});

inContainer("moves the rest when one file cannot be copied, and does not take what it moved for work of another session", () => {
    const {session,profile} = earlier(1);
    mkdirSync(join(session,"a-folder"));
    writeFileSync(join(session,"a-folder/file"),"moved");
    chmodSync(join(session,"a-folder"),0o500);
    writeFileSync(join(session,"closed.md"),"closed",{mode:0});
    for (let i = 0; i < 2; i++) {
        expect(retry()).toMatchObject({status:0,stdout:""});
        expect([readdirSync(session).sort(),readdirSync(profile).sort()]).toEqual([["closed.md","projects"],["a-folder","projects"]]);
    }
    chmodSync(join(session,"closed.md"),0o600);
    expect(retry()).toMatchObject({status:0,stdout:""});
    expect([existsSync(session),readdirSync(profile).sort()]).toEqual([false,["a-folder","closed.md","projects"]]);
});
