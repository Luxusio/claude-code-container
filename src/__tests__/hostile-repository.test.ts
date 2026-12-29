import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as extensionSource from "../plugin/adapters/git-source.js";
import type { References, Request, Worktree } from "../git/domain/model.js";
import { schemas } from "../git/presentation/schemas.js";
import { closed } from "../git/adapters/links.js";
import { ask, change as changeWith } from "../git/adapters/process.js";
import * as checkouts from "../integration/adapters/checkout.js";
import * as talkNames from "../talk/adapters/find.js";
import * as repositoryGit from "../repository/adapters/git.js";
import { createRepositoryFeature } from "../repository/presentation/feature.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { nativeOperations } from "../server/composition/operations.js";
import { ServerError } from "../server/adapters/errors.js";
import { createEvents } from "../server/application/events.js";
import { gitServer } from "./helpers/git-http.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";
import * as worktrees from "../worktree.js";

// The thread that asks Docker is built code. This computer has none for these tests.
vi.mock("../server/adapters/containers.js",async original => ({...await original<typeof import("../server/adapters/containers.js")>(),
    containerEngine:async () => { throw new ServerError("engine-missing","Docker is not installed."); }}));

const {nativeGit} = repositoryGit;

/**
 * One repository that names a program everywhere Git would run one, and another computer everywhere Git would connect.
 * Every request of the page and every other use of Git passes it. None of the programs may start, and nothing may reach
 * that computer, before the user has allowed it. The lists below are compared with what exists, so something new fails
 * here until it passes the repository too.
 */
let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>, http: Awaited<ReturnType<typeof gitServer>> | undefined;
/** The other computer: the first line of everything that reaches it. */
let elsewhere: Server, address: string, reached: string[];
beforeEach(async () => {
    box = gitSandbox("-C hostile repository");
    f = box.feature();
    reached = [];
    elsewhere = createServer(socket => {
        const place = reached.push("a connection") - 1;
        socket.on("error",() => { /* the other side may leave at any time */ });
        socket.once("data",data => {
            reached[place] = data.toString("latin1").split("\r\n")[0];
            socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        });
    });
    elsewhere.listen(0,"127.0.0.1");
    await once(elsewhere,"listening");
    address = "http://127.0.0.1:" + (elsewhere.address() as AddressInfo).port;
});
afterEach(() => {
    elsewhere.close();
    http?.close();
    http = undefined;
    box.close();
    vi.unstubAllEnvs();
});

const at = (cwd: string) => (...args: string[]) => execFileSync("git",args,{cwd,timeout:60000,env:{...process.env,GIT_EDITOR:undefined},encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
/** A program that leaves its name and then does its work. */
function trap(name: string, then = "cat") {
    const file = join(box.home,"trap-" + name);
    writeFileSync(file,`#!/bin/sh\necho "${name}" >> "${box.home}/ran"\n${then}\n`);
    chmodSync(file,0o755);
    // Git hands it to a shell, which would drop every backslash. Then nothing could run, and these tests would prove nothing.
    return file.replaceAll("\\","/");
}
/** The same for a setting that Git hands to a shell. The folder of a user can have a space in its name. */
const shell = (name: string, then?: string) => '"' + trap(name,then) + '"';
/** And for one in the place of an address. */
const ext = (name: string, then?: string) => trap(name,then).replaceAll(" ","% ");
/** What was started since the last call. */
function ran() {
    const file = join(box.home,"ran"), names = existsSync(file) ? readFileSync(file,"utf8").split("\n").filter(Boolean) : [];
    rmSync(file,{force:true});
    return [...new Set(names)].sort();
}
/** Everything passes here: no program was started and nobody was reached, whatever became of the work. */
async function quietly<T>(what: string, work: Promise<T>) {
    const result = await work.then(value => ({value,code:"done"}),(error: {code?: string}) => ({value:undefined,code:error.code}));
    expect(ran(),what).toEqual([]);
    expect(reached,what).toEqual([]);
    return result;
}

const hookNames = ["applypatch-msg","pre-applypatch","post-applypatch","pre-commit","pre-merge-commit","prepare-commit-msg","commit-msg","post-commit","pre-rebase",
    "post-checkout","post-merge","pre-push","reference-transaction","post-rewrite","post-index-change","pre-auto-gc","fsmonitor-watchman"];
function hooks(folder: string, prefix: string) {
    mkdirSync(folder,{recursive:true});
    for (const name of hookNames) cpSync(trap(prefix + name,"exit 0"),join(folder,name));
    return folder;
}
type Settings = [key: string, value: string][];
/** CCC never uses these, so it does not ask about them. */
const silent = (): Settings => [["core.fsmonitor",shell("fsmonitor","exit 1")],["core.pager",shell("pager")],["pager.log",shell("pager")],["pager.status",shell("pager")],
    ["pager.diff",shell("pager")],["pager.branch",shell("pager")],["core.editor",shell("editor","exit 0")],["sequence.editor",shell("editor","exit 0")],
    ["alias.status","!" + shell("alias")],["alias.lost","!" + shell("alias")],["interactive.diffFilter",shell("diff-filter")],["difftool.x.cmd",shell("tool")],
    ["mergetool.x.cmd",shell("tool")],["diff.tool","x"],["merge.tool","x"],["protocol.ext.allow","always"],["remote.ext.url","ext::" + ext("ext","exit 1")],
    ["remote.-u.url",box.home + "/server.git"],["remote.short.url","short:x"],["http.postBuffer","1048576"],["log.showSignature","true"],
    ["status.submoduleSummary","true"],["diff.submodule","log"],["submodule.recurse","true"],["fetch.recurseSubmodules","true"],["push.recurseSubmodules","check"]];
/** CCC asks before it uses these. */
const named = (): Settings => [["filter.evil.clean",shell("clean")],["filter.evil.smudge",shell("smudge")],["filter.evil.required","true"],["filter.long.process",shell("process")],
    ["diff.evil.textconv",shell("textconv")],["diff.evil.command",shell("diff-command")],["diff.external",shell("external")],["merge.evil.driver",shell("driver","exit 1")],
    ["core.hooksPath",hooks(join(box.home,"hooks"),"path-")],["hook.evil.command",shell("config-hook","exit 0")],["hook.evil.event","pre-commit"],
    ["core.sshCommand",shell("ssh","exit 1")],["core.askPass",trap("askpass")],["core.gitProxy",trap("proxy","exit 1")],["core.alternateRefsCommand",shell("alternate","exit 0")],
    ["credential.helper","!" + shell("helper")],["credential.https://example.invalid.helper","!" + shell("helper")],["gpg.program",trap("gpg","exit 1")],
    ["gpg.ssh.program",trap("gpg","exit 1")],["gpg.ssh.defaultKeyCommand",shell("gpg-key")],["remote.origin.uploadpack",shell("uploadpack","exit 1")],
    ["remote.origin.receivepack",shell("receivepack","exit 1")],["remote.vcs.vcs","evil"],["submodule.sub module.update","!" + shell("update")],
    ["trailer.x.command",shell("trailer")],["trailer.x.cmd",shell("trailer")],["gc.recentObjectsHook",shell("recent","exit 0")],["lfs.extension.x.clean",shell("lfs")]];
/** CCC also asks before Git connects elsewhere or in another way because of these. `servers` are addresses that are really used. */
const connecting = (...servers: string[]): Settings => [...servers.map((server): Settings[number] => ["url." + address + "/.insteadOf",server]),
    ["url." + address + "/push/.pushInsteadOf",box.home],["url.ext::" + ext("ext","exit 1") + " .insteadOf","short:"],
    ["http.proxy",address],["http.http://127.0.0.1.proxy",address],["http.https://example.invalid.sslVerify","false"],["http.extraHeader","X-Login: secret"],
    ["http.cookieFile",join(box.home,"cookies")],["credential.useHttpPath","true"],["credential.https://example.invalid.username","somebody"],
    ["remote.origin.proxy",address],["remote.origin.proxyAuthMethod","basic"],["remote.origin.lfsurl",address],["lfs.url",address],["lfs.pushurl",address],
    ["protocol.allow","always"],["protocol.http.allow","always"],["ssh.variant","simple"],["transfer.credentialsInUrl","allow"],["transfer.bundleURI","true"],
    ["fetch.bundleURI",address + "/bundle"],["fetch.uriProtocols","http"]];
function set(file: string, settings: Settings) { for (const [key,value] of settings) at(box.home)("config","--file",file,"--add",key,value); }
const asked = (settings: Settings) => settings.filter(([key]) => !/\.(required|event)$/.test(key)).map(([key]) => key.replace(/^[^.]+|[^.]+$/g,part => part.toLowerCase()));

const save = (name: string, content: string) => {
    box.put(name,content);
    box.git("add","-f","--",name);
    box.git("commit","-qm","write " + name);
    return box.git("rev-parse","HEAD");
};
const odd = "-- folder/--exec=x y.txt";
/** An ordinary repository with a submodule, a further working copy, a server, a signed commit and names that look like options. */
function build() {
    const module = join(box.home,"module");
    mkdirSync(module);
    at(module)("init","-q");
    writeFileSync(join(module,"m"),"1\n");
    at(module)("add",".");
    at(module)("commit","-qm","module");
    save(".gitattributes","* diff=evil merge=evil\n*.txt filter=evil\n*.bin filter=long\n");
    save("-rf","1\n");
    save("with space.bin","1\n");
    save(odd,Array.from({length:30},(_,i) => "line " + i).join("\n") + "\n");
    box.git("submodule","--quiet","add","--name","sub module",module,"sub module");
    box.git("commit","-qm","submodule");
    box.git("switch","-qc","side");
    save("-rf","side\n");
    box.git("switch","-q","main");
    save("-rf","main\n");
    const signed = box.git("cat-file","commit","HEAD").replace("\n\n","\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n") + "\n";
    const sha = execFileSync("git",["hash-object","-t","commit","-w","--stdin"],{cwd:box.root,input:signed,encoding:"utf8"}).trim();
    box.git("reset","-q","--hard",sha);
    box.git("update-ref","refs/heads/--force",sha);
    box.git("clone","-q","--bare",box.root,join(box.home,"server.git"));
    box.git("remote","add","origin",join(box.home,"server.git"));
    box.git("worktree","add","-q","-b","copy",join(box.home,"--copy of it"));
}
function change() {
    box.put("-rf",box.get("-rf") + "changed\n");
    box.put("with space.bin","changed\n");
    box.put(odd,box.get(odd).replace("line 3\n","line three\n").replace("line 20\n","line twenty\n"));
    box.put("--new file.txt","new\n");
    box.put("sub module/m","changed\n");
}

/** Every request that only looks, for one connected folder. */
function looks(checkout: string, path: string): Record<string,() => Promise<string[]>> {
    const api = <T>(name: string, params: object = {}) => f.api<T>(name,/^git(Repositories|Point)/.test(name) ? params : {checkout,...params});
    const look = async (name: string, params?: object) => [(await quietly(name,api(name,params))).code!];
    const status = async () => (await api<{changes: {id: string; layer: string}[]}>("gitStatus")).changes;
    // The submodule has one commit only.
    const quiet = ["-c","core.fsmonitor=false","-c","log.showSignature=false"], commits = at(path)(...quiet,"rev-list","HEAD").split("\n");
    const head = commits[0], older = commits[2] ?? head;
    const session = {id:"11111111-1111-4111-8111-111111111111",title:"x",state:"exited",refs:{checkouts:[checkout],cwdRef:checkout}};
    if (!box.running.length) box.running.push(session);
    const point = "22222222-2222-4222-8222-222222222222";
    return {
        gitRepositories:() => look("gitRepositories"),
        gitStatus:() => look("gitStatus"),
        async gitDiff() {
            const codes: string[] = [];
            for (const {id} of await status()) for (const whitespace of [true,false]) codes.push(...await look("gitDiff",{id,whitespace}));
            return codes;
        },
        gitGraph:() => look("gitGraph",{from:0,count:50}),
        gitSearch:() => look("gitSearch",{words:"write"}),
        gitCommitDetail:() => look("gitCommitDetail",{commit:head}),
        gitCompare:() => look("gitCompare",{from:older,to:head}),
        gitCommitDiff:() => look("gitCommitDiff",{from:older,to:head,path:"-rf"}),
        gitReferences:() => look("gitReferences"),
        gitReflog:() => look("gitReflog"),
        gitLost:() => look("gitLost"),
        gitCancel:() => look("gitCancel",{requestId:point}),
        gitConflict:async () => (await quietly("gitConflict",api("gitConflict",{id:"0".repeat(24)}))).code === "changed" ? ["done"] : ["not refused"],
        gitTrust:async () => (await quietly("gitTrust",api("gitTrust",{id:"0".repeat(24)}))).code === "changed" ? ["done"] : ["not refused"],
        gitPointAdd:() => look("gitPointAdd",{session:session.id,requestId:point,note:"x"}),
        gitPointList:() => look("gitPointList"),
        gitPointRemove:() => look("gitPointRemove",{id:point}),
        gitKeptForget:() => look("gitKeptForget",{id:point}),
    };
}
async function lookAtEverything() {
    const all = f.projects.list().flatMap(p => p.checkouts);
    expect(all).toHaveLength(3);
    for (const {id,path} of all) {
        const table = looks(id,path);
        // Of the two that are left out one changes the settings of the user, not of the repository, and one makes a repository.
        expect([...Object.keys(table),"gitAuthor","gitInit","gitPreview","gitRun"].sort()).toEqual(Object.keys(f.actions).sort());
        for (const [name,look] of Object.entries(table)) expect([...new Set(await look())].filter(c => c !== "done"),name + " " + path).toEqual([]);
        for (const [name,ask] of Object.entries(f.services.git!)) await quietly("services.git." + name,(ask as (p: string, c: string) => Promise<unknown>)(f.base.project,id));
    }
}

/** Every kind of request, in an order in which each one has something to do. Answers what was asked. */
async function changeEverything() {
    const done = new Map<string,Request>(), main = box.git("rev-parse","main");
    async function go(request: Request) {
        const {value:look} = await quietly("preview " + request.kind,f.preview(request));
        expect(look?.blocked,request.kind).toBeUndefined();
        const answer = await f.run({...request,...(look!.confirm ? {[look!.confirm.field]:true} : {})} as Request,look!.ids);
        // The user has allowed the hooks in `.git/hooks`. Everything else needs an answer of its own.
        expect(ran().filter(name => !name.startsWith("own-")),"run " + request.kind).toEqual([]);
        done.set(request.kind,request);
        return answer;
    }
    const row = async (path: string, layer?: string) => (await f.rows(path,layer))[0].id;
    const tree = async (path: string) => (await f.api<References>("gitReferences")).worktrees.find((w: Worktree) => w.path === path)!.id;
    async function lines(layer: string) {
        const id = await row(odd,layer), diff = await f.api<{lines: string[]}>("gitDiff",{id}), body = diff.lines.slice(diff.lines.findIndex(line => line.startsWith("@@")));
        return {file:id,lines:[body.filter(line => !line.startsWith("@@")).indexOf("+line three")]};
    }
    const resolve = async () => go({kind:"resolve",file:await row("-rf","conflict"),choice:"theirs"});

    await go({kind:"stage",files:[await row("-rf"),await row("with space.bin"),await row("--new file.txt")]});
    await go({kind:"unstage",files:[await row("with space.bin","staged")]});
    await go({kind:"stage-lines",...await lines("unstaged")});
    await go({kind:"unstage-lines",...await lines("staged")});
    await go({kind:"commit",message:"-m odd"});
    await go({kind:"stash",message:"--all",untracked:true});
    const stash = box.git("rev-parse","refs/stash");
    await go({kind:"stash-apply",stash});
    await go({kind:"stash-drop",stash});
    await go({kind:"stage",files:[await row(odd),await row("with space.bin")]});
    await go({kind:"commit",message:"rest"});
    at(join(box.root,"sub module"))("-c","core.fsmonitor=false","-c","core.hooksPath=/dev/null","checkout","-q","--","m");
    ran();
    const rest = box.git("rev-parse","HEAD");
    await go({kind:"revert",commit:rest});
    await go({kind:"cherry-pick",commit:rest});
    await go({kind:"uncommit",commit:box.git("rev-parse","HEAD")});
    await go({kind:"commit",message:"rest again"});
    await go({kind:"tag-create",name:"odd-$(x)",from:rest});
    await go({kind:"fetch",remote:"origin"});
    await go({kind:"push",remote:"origin",target:"main"});
    await go({kind:"branch-create",name:"topic/-x",from:main});
    await go({kind:"branch-rename",branch:"refs/heads/topic/-x",name:"topic/--y"});
    await go({kind:"switch",branch:"refs/heads/topic/--y"});
    expect(await go({kind:"merge",source:"refs/heads/side",mode:"no-ff"})).toMatchObject({state:"conflict"});
    await quietly("gitConflict",f.api("gitConflict",{id:await row("-rf","conflict")}));
    await resolve();
    await go({kind:"continue"});
    await go({kind:"switch",branch:"refs/heads/main"});
    await go({kind:"branch-delete",branch:"refs/heads/topic/--y"});
    for (const kind of ["skip","abort"] as const) {
        await go({kind:"branch-create",name:"again",from:box.git("rev-parse","side"),switch:true});
        expect(await go({kind:"rebase",onto:"refs/heads/main"})).toMatchObject({state:"conflict"});
        await go({kind});
        await go({kind:"switch",branch:"refs/heads/main"});
        await go({kind:"branch-delete",branch:"refs/heads/again"});
    }
    const {checkout} = await go({kind:"worktree-add",from:main,branch:"job"});
    const {path} = f.projects.list()[0].checkouts.find(c => c.id === checkout)!;
    await go({kind:"worktree-lock",worktree:await tree(path),locked:true});
    await go({kind:"worktree-lock",worktree:await tree(path),locked:false});
    f.projects.disconnect(f.base.project,checkout!);
    await go({kind:"worktree-connect",worktree:await tree(path)});
    await go({kind:"worktree-remove",worktree:await tree(path)});
    return done;
}
/** The kinds that the page can send, read from what checks them. */
function kinds() {
    const {options} = schemas.gitPreview.shape.request as unknown as {options: {shape: {kind: {values?: Set<string>; options?: string[]}}}[]};
    return options.flatMap(({shape:{kind}}) => kind.options ?? [...kind.values!]).sort();
}
/** Settings of the repository itself, of one working copy, of the submodule and of included files. */
function plant(settings: Settings) {
    const common = join(box.root,".git"), [copy] = readdirSync(join(common,"worktrees"));
    set(join(common,"config"),settings);
    set(join(common,"modules/sub module/config"),settings.filter(([key]) => !key.startsWith("remote.")));
    set(join(common,"config"),[["extensions.worktreeConfig","true"]]);
    set(join(common,"worktrees",copy,"config.worktree"),settings.filter(([key]) => !key.startsWith("remote.")));
}

it("starts none of its programs for any request of the page before the user has allowed them",{timeout:300000},async () => {
    build();
    f.projects.connect(f.base.project,realpathSync(join(box.home,"--copy of it")));
    f.projects.connect(f.base.project,join(box.root,"sub module"));
    // First what CCC never uses. It asks nothing, so every request really does its work.
    hooks(join(box.root,".git/hooks"),"own-");
    plant(silent());
    change();
    ran();
    const asks = (await quietly("gitStatus",f.status())).value!.untrusted!;
    // Only the hooks, which then run with the changes.
    expect(asks.commands.filter(command => !/^훅(이 쓰는 파일)? /.test(command))).toEqual([]);
    await lookAtEverything();
    await quietly("gitTrust",f.api("gitTrust",{id:asks.id}));
    const requests = await changeEverything();
    expect([...requests.keys()].sort()).toEqual(kinds());

    // Then everything that needs an answer.
    const own = join(box.root,".git/config"), programs = named(), connections = connecting(box.home + "/server.git");
    plant(programs);
    const onlyPrograms = readFileSync(own);
    plant(connections);
    writeFileSync(join(box.home,"more"),`[filter "plain"]\n\tclean = ${JSON.stringify(shell("include"))}\n`);
    writeFileSync(join(box.home,"some"),`[filter "if"]\n\tclean = ${JSON.stringify(shell("include-if"))}\n`);
    set(own,[["include.path",join(box.home,"more")],["includeIf.gitdir:**.path",join(box.home,"some")]]);
    change();
    ran();
    const {untrusted} = (await quietly("gitStatus",f.status())).value!, shown = untrusted!.commands.map(command => command.slice(0,command.indexOf(" = ")));
    for (const key of [...asked([...programs,...connections]),"filter.plain.clean","filter.if.clean"]) expect(shown,key).toContain(key);
    for (const key of ["filter.evil.clean","http.proxy"]) expect(shown).toContain("sub module: " + key);
    expect(untrusted!.commands.join("\n")).not.toContain("secret");
    await lookAtEverything();
    for (const [kind,request] of requests) {
        expect((await quietly("preview " + kind,f.preview(request))).value?.blocked?.code,kind).toBe("untrusted");
        expect((await quietly("run " + kind,f.run(request,{}))).code,kind).toBe("untrusted");
    }

    // The other computer is really there: ordinary Git reaches it. It answers from this process, so Git must not hold it up.
    const visit = (url: string) => new Promise<void>(done => { execFile("git",["ls-remote",url],{cwd:box.root,timeout:60000},() => done()); });
    await visit(box.home + "/server.git");
    expect(reached.join("\n")).toContain("/info/refs");
    reached.length = 0;
    await visit("http://git.example.invalid/x");
    expect(reached.join("\n")).toContain("GET http://git.example.invalid/x/info/refs");

    // So are the programs, once nothing leads Git away from their server.
    writeFileSync(own,onlyPrograms);
    const git = (...args: string[]) => { try { at(box.root)(...args); } catch { /* most of them fail */ } };
    for (const args of [["status"],["log"],["tag","-a","edited"],["checkout-index","--prefix=out/","-a"],["diff"],["show","side"],["show","--textconv","main:-rf"],["cat-file","--textconv","main:-rf"],["-c","diff.external=","diff","--no-ext-diff"],
        ["add","-A"],["commit","-m","x"],["commit","--no-verify","-m","y"],["merge","side"],["fetch","origin"],["push","origin","main"],["fetch","ext"],
        ["fetch","ssh://127.0.0.1:1/x"],["fetch","git://127.0.0.1:1/x"],["lost"]]) git(...args);
    expect(ran()).toEqual(expect.arrayContaining(["alias","clean","config-hook","diff-command","driver","editor","ext","fsmonitor","gpg","path-pre-commit","process","proxy","receivepack",
        "smudge","ssh","textconv","uploadpack"]));
});

/** Stand-ins only for the list of sessions and what else other areas give. */
function repositoryFeature() {
    const services: FeatureContext["services"] = {}, events = createEvents(Date.now,error => { throw error; });
    const {actions} = createRepositoryFeature({projects:f.projects,events,operations:nativeOperations(),services,sessions:{list:async () => ({sessions:[]})}} as unknown as FeatureContext);
    const call = (name: string, params: object) => quietly(name,Promise.resolve().then(() => actions![name].run(actions![name].input.parse(params) as never)) as Promise<any>);
    return {names:Object.keys(actions!),call,services};
}

it("starts none of its programs for the repositories, which leave them out without asking",{timeout:300000},async () => {
    build();
    http = await gitServer(box.home);
    hooks(join(box.root,".git/hooks"),"own-");
    plant([...silent(),...named(),...connecting(box.home + "/server.git",http.url)]);
    change();
    ran();
    const {project} = f.base, {names,call,services} = repositoryFeature(), requestId = () => crypto.randomUUID();
    const passed = new Set<string>(), go = (name: string, params: object) => { passed.add(name); return call(name,params); };
    const [own] = (await go("repositoryList",{project})).value.repositories;
    // Its files need a filter that nobody allowed, so there is no copy, but also no program.
    expect((await go("repositoryFork",{project,requestId:requestId(),repository:own.id,base:"main",branch:"job"})).code).toBe("filter-local");

    // A clone of the server, whose settings a session changes afterwards.
    const added = await go("repositoryAdd",{project,requestId:requestId(),url:http.url + "/server.git"});
    expect(added.code).toBe("done");
    const original = readdirSync(join(box.home,".ccc/repositories"),{recursive:true,encoding:"utf8"}).find(name => name.replaceAll("\\","/").endsWith(".git/config"))!;
    const common = join(box.home,".ccc/repositories",original,"..");
    set(join(common,"config"),[...silent(),...named(),...connecting(http.url)].filter(([key]) => !key.startsWith("filter.")));
    hooks(join(common,"hooks"),"own-");
    ran();
    expect((await go("repositoryAddress",{project,repository:added.value.repository,url:http.url + "/server.git"})).code).toBe("done");
    const forked = await go("repositoryFork",{project,requestId:requestId(),repository:added.value.repository,base:"side",branch:"task"});
    expect(forked.code).toBe("done");
    const {checkout,path} = forked.value, {folders} = (await go("repositoryList",{project})).value, {copy} = folders.find((x: {checkout: string}) => x.checkout === checkout);
    writeFileSync(join(path,"-rf"),"work\n");
    expect((await go("repositoryInspect",{project,copy})).value).toMatchObject({changes:1});
    expect((await go("repositoryResume",{project,copy})).code).toBe("done");
    expect((await go("repositoryRelink",{project,checkout,path})).code).toBe("done");
    expect((await go("repositoryTarget",{project,checkout,requestId:requestId()})).code).toBe("target-folder");
    expect((await go("repositoryTarget",{project,checkout,requestId:requestId(),create:true})).code).toBe("done");
    writeFileSync(join(path,"-rf"),"side\n");
    const {head,contents} = (await go("repositoryInspect",{project,copy})).value;
    // Another copy of the same repository only leaves the list.
    const second = await go("repositoryFork",{project,requestId:requestId(),repository:added.value.repository,base:"side",branch:"second"});
    const listed = (await go("repositoryList",{project})).value.folders.find((x: {checkout: string}) => x.checkout === second.value.checkout);
    expect((await go("repositoryForget",{project,copy:listed.copy})).code).toBe("done");
    expect(existsSync(second.value.path)).toBe(true);
    expect((await go("repositoryClean",{project,copy,requestId:requestId(),head,contents})).code).toBe("done");
    // The same repository at a new address. What its settings make of that address does not count.
    cpSync(join(box.home,"server.git"),join(box.home,"moved.git"),{recursive:true});
    expect((await go("repositoryAddress",{project,repository:added.value.repository,url:http.url + "/moved.git"})).code).toBe("done");
    expect((await go("repositoryProviders",{})).code).toBe("done");
    expect((await go("repositorySearch",{provider:"none",query:""})).code).toBe("unknown-provider");
    expect([...passed].sort()).toEqual([...names].sort());
    expect(Object.keys(services.repositories!).sort()).toEqual(["list","prepare"]);
});

const source = fileURLToPath(new URL("..",import.meta.url));
/** Files of the product with their text, by their path in `src`. */
const files = () => readdirSync(source,{recursive:true,encoding:"utf8"}).filter(name => name.endsWith(".ts") && !name.startsWith("__tests__"))
    .map(name => ({path:name.replaceAll("\\","/"),text:readFileSync(join(source,name),"utf8")}));
/** What the page can reach of `worktree.ts`: everything imported from it, except by `ccc` in a terminal. */
function fromWorktrees() {
    const lists = files().filter(({path}) => path !== "index.ts").flatMap(({text}) => [...text.matchAll(/import \{([^}]*)\} from "[^"]*\/worktree\.js"/g)]);
    return [...new Set(lists.flatMap(([,names]) => names.split(",").map(name => name.trim()).filter(Boolean)))];
}

it("starts none of its programs for any single use of Git by repositories, integrations, plugins and containers",{timeout:300000},async () => {
    build();
    http = await gitServer(box.home);
    hooks(join(box.root,".git/hooks"),"own-");
    plant([...silent(),...named(),...connecting(box.home + "/server.git",http.url)]);
    change();
    const common = join(box.root,".git"), [name] = readdirSync(join(common,"worktrees")), directory = join(common,"worktrees",name), main = box.git("rev-parse","main~1");
    const copy = realpathSync(join(box.home,"--copy of it"));
    const place = join(box.home,"--new folder"), server = http.url + "/server.git";
    ran();
    const uses: Record<string,Record<string,() => unknown>> = {
        nativeGit:{
            link:() => nativeGit.link(box.root),
            status:() => nativeGit.status(box.root),
            open:() => nativeGit.open(box.root),
            enclosing:() => nativeGit.enclosing(join(box.root,"sub module")),
            firstCommit:() => nativeGit.firstCommit(box.root),
            emptySubmodules:() => nativeGit.emptySubmodules(box.root),
            operation:() => nativeGit.operation(common),
            locked:() => nativeGit.locked(directory),
            leftovers:() => nativeGit.leftovers(box.root,"main"),
            foreign:() => nativeGit.foreign(box.root,main),
            preparing:() => nativeGit.preparing(directory),
            contains:() => nativeGit.contains(box.root,main),
            clone:() => nativeGit.clone(server,join(box.home,"--clone of it")),
            origin:() => nativeGit.origin(common),
            refresh:() => nativeGit.refresh(common,server),
            serves:async () => expect(await nativeGit.serves(common,server)).toBe(true),
            setOrigin:async () => {
                at(box.root)("config","remote.origin.pushurl",server);
                await nativeGit.setOrigin(common,server,url => url === server);
                expect(at(box.root)("config","--get-regexp","^remote\\.origin\\.(push)?url$")).toBe("remote.origin.url " + server);
            },
            candidates:() => nativeGit.candidates(common,"side"),
            obstacle:async () => expect(await nativeGit.obstacle(common,"main/x")).toBe("main"),
            ancestor:() => nativeGit.ancestor(common,main,"main"),
            worktrees:() => nativeGit.worktrees(common),
            branch:() => nativeGit.branch(common,"main"),
            heldElsewhere:() => nativeGit.heldElsewhere(common,"main",main),
            followers:() => nativeGit.followers(common,"main"),
            createBranch:() => nativeGit.createBranch(common,"made",main),
            follow:() => nativeGit.follow(common,"made","origin/main"),
            addWorktree:() => nativeGit.addWorktree(common,place,"made"),
            fill:async () => expect(await code(nativeGit.fill(place,"made"))).toBe("filter-local"),
            complete:() => nativeGit.complete(directory),
            removeWorktree:() => nativeGit.removeWorktree(common,place,true),
            deleteBranch:async () => expect(await nativeGit.deleteBranch(common,"made",main)).toBe(true),
            registeredWork:() => { rmSync(copy,{recursive:true}); return nativeGit.registeredWork(common,copy); },
        },
        talkNames:{projectFiles:async () => expect(await talkNames.projectFiles()(box.root)).not.toEqual([])},
        checkouts:{
            describeCheckout:async () => expect(await checkouts.describeCheckout(box.root)).toMatchObject({branch:"main"}),
            mergeTarget:() => checkouts.mergeTarget(box.root,"main"),
            hasBranch:async () => expect(await checkouts.hasBranch(box.root,"side")).toBe(true),
        },
        // What an action on the container of a working copy looks at. Nobody is asked before that.
        worktrees:{
            isWorktreeWorkspace:() => expect(worktrees.isWorktreeWorkspace(copy)).toBe(true),
            assertWorkspaceReady:() => worktrees.assertWorkspaceReady(copy,undefined,box.root,{allowTrackedGitlinks:true}),
            getWorktreeGitMounts:() => expect(worktrees.getWorktreeGitMounts(copy)).not.toEqual([]),
            enclosingGitWorkingTree:() => expect(worktrees.enclosingGitWorkingTree(copy)).toBe(copy),
            getWorkspacePath:() => worktrees.getWorkspacePath(box.root,"side"),
            validateBranchName:() => worktrees.validateBranchName("side"),
            // For `ccc @branch` alone, but its look at the work is that of the page.
            workspaceRepositoryNames:() => worktrees.workspaceRepositoryNames(box.root),
            terminalSafeLiteral:() => worktrees.terminalSafeLiteral("side"),
        },
        extensionSource:{
            checkRepository:() => extensionSource.checkRepository(server),
            // The submodule is refused, but only after everything was fetched. Its own folder has none.
            readRepository:async () => {
                await expect(extensionSource.readRepository(server)).rejects.toMatchObject({code:"package-unsafe"});
                const files = join(box.home,"files");
                mkdirSync(files);
                at(files)("init","-q");
                writeFileSync(join(files,".gitattributes"),"* filter=evil diff=evil export-subst\n");
                writeFileSync(join(files,"--main.mjs"),"1\n");
                at(files)("add",".");
                at(files)("commit","-qm","files");
                set(join(files,".git/config"),named());
                hooks(join(files,".git/hooks"),"own-");
                expect((await extensionSource.readRepository(http!.url + "/files/.git")).files.map(x => x.path)).toEqual(["--main.mjs",".gitattributes"]);
            },
        },
    };
    // `fill` uses the other one.
    expect(Object.keys(repositoryGit)).toEqual(["handOver","nativeGit"]);
    const present = {worktrees:fromWorktrees(),nativeGit:Object.keys(nativeGit),checkouts:Object.keys(checkouts),talkNames:Object.keys(talkNames),extensionSource:Object.keys(extensionSource)};
    for (const [area,names] of Object.entries(present)) {
        expect(Object.keys(uses[area]).sort(),area).toEqual(names.sort());
        for (const [use,work] of Object.entries(uses[area])) {
            const {code:outcome} = await quietly(area + "." + use,Promise.resolve().then(work));
            expect(outcome,area + "." + use).toBe("done");
        }
    }
});

it.each(["by its settings","by the environment"])("fetches nothing through a command in the place of an address for ccc @branch, allowed %s",way => {
    save("big","only here\n");
    const blob = box.git("rev-parse","HEAD:big");
    rmSync(join(box.root,".git/objects",blob.slice(0,2),blob.slice(2)));
    set(join(box.root,".git/config"),[["core.repositoryFormatVersion","1"],["extensions.partialClone","origin"],["remote.origin.promisor","true"],
        ["remote.origin.url","ext::" + ext("ext","exit 1")],["protocol.ext.allow","always"]]);
    if (way === "by the environment") vi.stubEnv("GIT_ALLOW_PROTOCOL","ext:https");
    // Without protection it does run, so this proves something.
    try { at(box.root)("fetch","origin"); } catch { /* the program gives no answer */ }
    expect(ran()).toEqual(["ext"]);
    try { worktrees.createWorkspace(box.root,"task"); } catch { /* one file cannot be written */ }
    expect(ran()).toEqual([]);
});

it("starts no alias in the place of a program for a made-up kind of address",async () => {
    save("big","only here\n");
    worktrees.createWorkspace(box.root,"old");
    const lose = (object: string) => { const id = box.git("rev-parse",object); rmSync(join(box.root,".git/objects",id.slice(0,2),id.slice(2))); };
    lose("HEAD:big");
    set(join(box.root,".git/config"),[["core.repositoryFormatVersion","1"],["extensions.partialClone","origin"],["remote.origin.promisor","true"],
        ["remote.origin.url","zz::x"],["protocol.zz.allow","always"],["alias.remote-zz","!" + shell("alias","exit 1")]]);
    try { at(box.root)("fetch","origin"); } catch { /* the program gives no answer */ }
    // Git does not wait for the end of the alias.
    const started = async () => { await new Promise(done => setTimeout(done,400)); return ran(); };
    expect(await started()).toEqual(["alias"]);
    try { worktrees.createWorkspace(box.root,"task"); } catch { /* one file cannot be written */ }
    expect(await started(),"create").toEqual([]);
    await changeWith(box.root,["fetch","origin"],{closed:closed({commonDir:join(box.root,".git"),gitDir:join(box.root,".git")},({path}) => new Error(path))});
    expect(await started(),"fetch").toEqual([]);
    await ask(["ls-remote","--","origin"],{cwd:box.root,env:{GIT_ALLOW_PROTOCOL:undefined}});
    expect(await started(),"ls-remote").toEqual([]);
    lose("HEAD^{tree}");
    try { worktrees.removeWorkspace(box.root,"old",{}); } catch { /* the state is not known */ }
    expect(await started(),"remove").toEqual([]);
});

it("knows every file that starts Git or uses the part that does",() => {
    const all = files(), having = (pattern: RegExp) => all.filter(({text}) => pattern.test(text)).map(({path}) => path).sort();
    // The page reaches only a part of `worktree.ts`, which is compared above. The rest is for `ccc` in a terminal, in a folder that the user opened there.
    expect(having(/\b(spawn|spawnSync|exec|execSync|execFile|execFileSync|startProgram|runner)\(\s*(?:hostProgram\()?["'`]git\b/))
        // Those in `credentials` only run `git config`, which starts nothing of a repository. One reads the settings of the computer in the home folder.
        // The other asks who commits in a project and takes no answer of the repository itself. host-git-config.test.ts compares that.
        .toEqual(["credentials/adapters/host-git-config.ts","credentials/adapters/system-line-ends.ts","git/adapters/host-git.ts","git/adapters/process.ts"]);
    // `files.js` only reads files, and `lock.js` only keeps others waiting. The workspaces of `ccc` in a terminal use no other part than `host-git.js`.
    expect(having(/from "[^"]*git\/adapters\/(?!(files|lock)\.js)/).filter(path => !path.startsWith("workspace/")))
        // `index.ts` only asks whether Git is there, by its version and in no repository.
        .toEqual(["index.ts","integration/adapters/checkout.ts","plugin/adapters/git-source.ts",
            // Reads the links between working trees and starts nothing.
            "project/composition/native.ts",
            "repository/adapters/git.ts","repository/adapters/safe-git.ts",
            // Reads the same links.
            "server/composition/past-talks.ts",
            // Makes a repository in the empty folder of a new project.
            "server/presentation/api.ts","talk/adapters/find.ts"]);
    expect(having(/from "[^"]*git\/adapters\/(?!(files|host-git|lock)\.js)/).filter(path => path.startsWith("workspace/"))).toEqual([]);
    // `safe-git.ts` passes on what starts Git. Everything that `git.ts` makes of it is compared above.
    expect(having(/["'][^"']*\/safe-git\.js["']/)).toEqual(["repository/adapters/git.ts"]);
});
