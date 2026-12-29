import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Preview, References } from "../git/domain/model.js";
import { closed } from "../git/adapters/links.js";
import { ask, change } from "../git/adapters/process.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>, holder: ChildProcess | undefined, silent: Server | undefined;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(async () => {
    await release();
    silent?.close();
    silent = undefined;
    box.close();
});
const save = (name: string, content: string, message = name) => {
    box.put(name,content);
    box.git("add","-A");
    box.git("commit","-qm",message);
    return box.git("rev-parse","HEAD");
};
/** Opens a file like Excel does: others may read it, but not delete it. */
async function hold(name: string, access = "Read", share = "Read") {
    holder = spawn("powershell.exe",["-NoProfile","-Command",`$f = [IO.File]::Open('${join(box.root,name)}','Open','${access}','${share}'); 'open'; Start-Sleep 60`],{windowsHide:true,stdio:["ignore","pipe","ignore"]});
    await once(holder.stdout!,"data");
}
async function release() {
    if (!holder) return;
    const ended = once(holder,"exit");
    holder.kill();
    await ended;
    holder = undefined;
}
const windows = it.runIf(process.platform === "win32");

it("asks for a name and an address only if Git has none, and keeps them for every repository", async () => {
    save("a","1\n");
    writeFileSync(join(box.home,"gitconfig"),"[user]\n\tuseConfigOnly = true\n");
    box.put("a","2\n");
    await f.stage(await f.rows("a"));
    const request = {kind:"commit" as const,message:"처음"};
    expect((await f.preview(request)).blocked?.code).toBe("no-author");
    expect((await f.preview({kind:"stash",message:"",untracked:false})).blocked?.code).toBe("no-author");
    for (const wrong of [{name:"",email:"a@b"},{name:"<a>",email:"a@b"},{name:"a",email:"없음"},{name:"--unset",email:"a@b"}]) expect(await code(f.api("gitAuthor",wrong))).not.toBe("done");
    await f.api("gitAuthor",{name:"김 경재",email:"kim@example.com"});
    expect((await f.go(request)).state).toBe("done");
    expect(box.git("log","-1","--format=%an <%ae>")).toBe("김 경재 <kim@example.com>");
    expect(readFileSync(join(box.root,".git/config"),"utf8")).not.toContain("kim@");
});

windows("refuses to switch, merge and rebase while another program holds a file that would change", async () => {
    save("report.xlsx","v1\n");
    save("same","1\n");
    box.git("switch","-qc","other");
    save("report.xlsx","v2\n");
    const tip = save("neu","x\n");
    box.git("switch","-q","main");
    await hold("same");
    expect((await f.preview({kind:"switch",branch:"refs/heads/other"})).blocked,"a file that stays as it is").toBeUndefined();
    await release();
    await hold("report.xlsx");
    for (const request of [{kind:"switch",branch:"refs/heads/other"},{kind:"merge",source:"refs/heads/other",mode:"ff"},{kind:"rebase",onto:tip}] as const) {
        const {blocked} = await f.preview(request);
        expect([request.kind,blocked?.code,blocked?.message.includes("report.xlsx")]).toEqual([request.kind,"files-open",true]);
    }
    // Without a dialog the change itself asks, right before Git begins.
    const there = {kind:"switch" as const,branch:"refs/heads/other"}, {blocked,ids} = await f.api<Preview>("gitPreview",{request:there,direct:true});
    expect([blocked,await code(f.run(there,ids)),box.git("branch","--show-current")]).toEqual([undefined,"files-open","main"]);
    await release();
    expect((await f.go({kind:"switch",branch:"refs/heads/other"})).state).toBe("done");
    expect([box.get("report.xlsx"),box.git("status","--porcelain")]).toEqual(["v2\n",""]);
});

windows("tells which files a switch left behind when a program opened them at the last moment", async () => {
    save("report.xlsx","v1\n");
    box.git("switch","-qc","other");
    save("report.xlsx","v2\n");
    box.git("switch","-q","main");
    const {ids} = await f.preview({kind:"switch",branch:"refs/heads/other"}), files = await import("node:fs/promises"), {rename} = files;
    await hold("report.xlsx");
    // The check before the switch does not see it yet.
    const blind = vi.spyOn(files.default,"rename").mockImplementation(async (from,to) => { if (from !== to) await rename(from,to); });
    try {
        const done = await f.run({kind:"switch",branch:"refs/heads/other"},ids).then(o => o.note,(e: Error & {code: string}) => e.code);
        expect(done).toMatch(/files-open|report\.xlsx/);
    } finally { blind.mockRestore(); }
});

windows("names the file that another program lets nobody read, and stages nothing", async () => {
    save("a","1\n");
    box.put("a","2\n");
    box.put("~$견적.xlsx","x\n");
    await hold("~$견적.xlsx","ReadWrite","None");
    const refusal = await f.stage([...await f.rows("a"),...await f.rows("~$견적.xlsx")]).then(() => undefined,(e: Error & {code: string}) => e);
    expect([refusal?.code,refusal?.message.includes("~$견적.xlsx"),box.git("diff","--cached","--name-only")]).toEqual(["files-open",true,""]);
    await release();
    await f.stage([...await f.rows("a"),...await f.rows("~$견적.xlsx")]);
    expect(box.git("diff","--cached","--name-only").split("\n")).toHaveLength(2);
});

windows("takes no change back while another program holds its file, neither of a changed nor of a new one", async () => {
    save("report.xlsx","v1\n");
    box.put("report.xlsx","v2\n");
    box.put("new.xlsx","x\n");
    for (const name of ["report.xlsx","new.xlsx"]) {
        await hold(name);
        const files = (await f.rows(name)).map(r => r.id);
        for (const request of [{kind:"stash",message:"",untracked:true,files},{kind:"stash",message:"",untracked:true}] as const) {
            const {blocked} = await f.preview(request);
            expect([name,blocked?.code,blocked?.message.includes(name)]).toEqual([name,"files-open",true]);
        }
        await release();
    }
    expect((await f.go({kind:"stash",message:"",untracked:true})).state).toBe("done");
    expect([box.get("report.xlsx"),box.git("status","--porcelain")]).toEqual(["v1\n",""]);
});

windows("knows a branch that is rebased in another copy, and a copy whose folder is gone", async () => {
    save("a","1\n");
    box.git("branch","topic");
    save("a","main\n");
    const copy = join(box.home,"사본 topic"), lost = join(box.home,"lost");
    box.git("worktree","add","-q",copy,"topic");
    box.git("worktree","add","-q","-b","lost",lost);
    const inCopy = (...args: string[]) => { try { box.git("-C",copy,...args); } catch { /* it stops at the conflict */ } };
    writeFileSync(join(copy,"a"),"topic\n");
    inCopy("commit","-qam","topic");
    inCopy("rebase","main");
    const {worktrees} = await f.api<References>("gitReferences");
    expect(worktrees.map(w => w.path)).toEqual([box.root,lost,copy].sort((a,b) => Number(a !== box.root) - Number(b !== box.root) || (a < b ? -1 : 1)));
    expect(worktrees.find(w => w.path === copy)?.holds).toEqual(["refs/heads/topic"]);
    expect((await f.preview({kind:"branch-delete",branch:"refs/heads/topic"})).blocked?.code).toBe("branch-in-use");
    rmSync(lost,{recursive:true});
    const gone = (await f.api<References>("gitReferences")).worktrees.find(w => w.path === lost)!;
    expect(gone.missing).toBe(true);
    expect((await f.go({kind:"worktree-remove",worktree:gone.id,missing:true})).state).toBe("done");
    expect(box.git("worktree","list")).not.toContain("lost");
});

windows("removes a copy with links and long paths completely, and nothing of one that is in use", async () => {
    save("a","1\n");
    box.put(".git/info/exclude","node_modules\n");
    const copy = join(box.home,"copy"), store = join(box.home,"store"), deep = join(copy,"node_modules",...Array.from({length:12},() => "sehr-langer-ordnername"));
    box.git("worktree","add","-q","-b","copy",copy);
    mkdirSync(store);
    writeFileSync(join(store,"keep"),"x");
    mkdirSync(deep,{recursive:true});
    writeFileSync(join(deep,"file"),"x");
    symlinkSync(store,join(copy,"node_modules","linked"),"junction");
    const remove = async () => {
        const {id} = (await f.api<References>("gitReferences")).worktrees.find(w => w.path === copy)!;
        return f.go({kind:"worktree-remove",worktree:id,ignored:true});
    };
    holder = spawn("powershell.exe",["-NoProfile","-Command","'here'; Start-Sleep 60"],{cwd:copy,windowsHide:true,stdio:["ignore","pipe","ignore"]});
    await once(holder.stdout!,"data");
    expect(await code(remove())).toBe("files-open");
    expect([existsSync(join(copy,"a")),existsSync(join(deep,"file"))]).toEqual([true,true]);
    await release();
    expect((await remove()).state).toBe("done");
    expect([existsSync(copy),existsSync(join(store,"keep"))]).toEqual([false,true]);
});

windows("ends Git with everything it started, at the limit and when the user cancels", async () => {
    silent = createServer(socket => { /* It never answers. */ socket.on("error",() => { /* Git was ended */ }); }).listen(0,"127.0.0.1");
    await once(silent,"listening");
    const url = `http://127.0.0.1:${(silent.address() as {port: number}).port}/x.git`;
    const running = () => new Promise<number>(done => {
        const list = spawn("powershell.exe",["-NoProfile","-Command",`@(Get-CimInstance Win32_Process -Filter "Name like 'git%'" | Where-Object { $_.CommandLine -like '*${url}*' }).Count`],{windowsHide:true});
        let out = "";
        list.stdout.on("data",text => { out += text; });
        list.once("close",() => done(Number(out)));
    });
    let from = Date.now();
    expect((await ask(["ls-remote",url],{cwd:box.root,timeout:1500,env:{GIT_ALLOW_PROTOCOL:"http"}})).stopped).toBe("time");
    expect(Date.now() - from).toBeLessThan(10000);
    const stop = new AbortController();
    setTimeout(() => stop.abort(),1500);
    from = Date.now();
    expect((await change(box.root,["fetch",url],{signal:stop.signal,closed:closed({commonDir:join(box.root,".git"),gitDir:join(box.root,".git")},({path}) => new Error(path))})).cancelled).toBe(true);
    expect(Date.now() - from).toBeLessThan(10000);
    expect(await running()).toBe(0);
});
