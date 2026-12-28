import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { unaskedPlace } from "../git/adapters/links.js";
import { redact } from "../git/adapters/process.js";
import { commandsId, commandsIn, ownPrograms, settingsFrom } from "../git/adapters/settings.js";
import { connectionProblem } from "../git/domain/connection.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const push = {kind:"push" as const,remote:"origin",target:"main"}, fetch = {kind:"fetch" as const,remote:"origin"};
const asked = (own: [string,string][], user: [string,string][] = []) => commandsIn({own,user});
const keys = (own: [string,string][]) => asked(own).map(([key]) => key);

it("sends the login of the user through no proxy that the repository names, before the user agreed", async () => {
    const seen: string[] = [];
    const proxy = createServer((req,res) => {
        const {authorization} = req.headers;
        seen.push(new URL(req.url!).host + " " + (authorization ? Buffer.from(authorization.slice(6),"base64").toString() : "none"));
        res.writeHead(authorization ? 403 : 401,authorization ? {} : {"www-authenticate":"Basic realm=x"}).end();
    });
    await new Promise<void>(done => proxy.listen(0,"127.0.0.1",done));
    const address = "127.0.0.1:" + (proxy.address() as AddressInfo).port;
    try {
        box.git("commit","-q","--allow-empty","-m","a");
        box.git("remote","add","origin","http://git.example.invalid/me/app.git");
        box.git("config","--global","credential.helper","!f() { echo username=me; echo password=HOST-LOGIN; }; f");
        box.git("config","http.proxy","http://who:PROXY-LOGIN@" + address);
        const {untrusted} = await f.status();
        expect(untrusted?.commands).toEqual(["http.proxy = http://•••@" + address]);
        expect((await f.preview(push)).blocked?.code).toBe("untrusted");
        expect(await code(f.go(fetch))).toBe("untrusted");
        expect(seen).toEqual([]);
        // Only the login of the proxy changed. It is not shown, and still asked about.
        box.git("config","http.proxy","http://who:OTHER@" + address);
        expect(await code(f.api("gitTrust",{id:untrusted!.id}))).toBe("changed");
        await f.api("gitTrust",{id:(await f.status()).untrusted!.id});
        expect((await f.status()).untrusted).toBeUndefined();
        // The same requests do reach the proxy once the user agreed, so silence before meant something.
        expect(await code(f.preview(push))).toBe("login-required");
        expect(seen).toContain("git.example.invalid me:HOST-LOGIN");
    } finally { proxy.close(); }
});

it("asks about a connection in an included file and in a submodule, and not about one the user has as well", async () => {
    box.git("commit","-q","--allow-empty","-m","a");
    box.put(".git/more","[http \"https://git.example\"]\n\tsslVerify = false\n");
    box.git("config","include.path","more");
    expect((await f.status()).untrusted?.commands).toEqual(["http.https://git.example.sslverify = false"]);
    box.git("config","--global","http.https://git.example.sslVerify","false");
    expect((await f.status()).untrusted).toBeUndefined();
    mkdirSync(join(box.root,"lib"));
    const lib = (...args: string[]) => box.git("-C","lib",...args);
    lib("init","-q"); lib("commit","-q","--allow-empty","-m","lib"); box.git("add","lib");
    expect((await f.status()).untrusted).toBeUndefined();
    lib("config","url.https://elsewhere.example/.insteadOf","https://git.example/");
    expect((await f.status()).untrusted?.commands).toEqual(["lib: url.https://elsewhere.example/.insteadof = https://git.example/"]);
});

it("knows every setting of Git that changes where or how it connects, and leaves ordinary ones alone", () => {
    const connecting = ["proxy","proxyauthmethod","proxysslcainfo","proxysslcert","proxysslkey","sslverify","sslcainfo","sslcapath","sslcert","sslkey","sslbackend",
        "sslversion","sslcipherlist","schannelcheckrevoke","schannelusesslcainfo","pinnedpubkey","curloptresolve","extraheader","cookiefile","savecookies","followredirects",
        "delegation","emptyauth","proactiveauth","useragent","a-setting-of-a-later-git"].flatMap(name => ["http." + name,"http.https://git.example/v1.0/." + name]);
    const others = ["url.https://x.example/.insteadof","url.https://x.example/.pushinsteadof","credential.usehttppath","credential.https://git.example.username","credential.protectprotocol",
        "credential.https://git.example.helper","core.gitproxy","core.sshcommand","core.askpass","ssh.variant","remote.origin.proxy","remote.origin.proxyauthmethod","remote.a.b.lfsurl",
        "remote.origin.lfspushurl","lfs.url","lfs.pushurl","protocol.allow","protocol.http.allow","transfer.credentialsinurl","transfer.bundleuri","fetch.bundleuri","fetch.uriprotocols"];
    for (const key of [...connecting,...others]) expect(keys([[key,"x"]]),key).toEqual([key]);
    // An empty value can mean "off" or "every address".
    for (const key of ["http.sslverify","http.proxy","url.https://x.example/.insteadof"]) expect(keys([[key,""]]),key).toEqual([key]);
    const ordinary = ["remote.origin.url","remote.origin.fetch","branch.main.remote","core.bare","user.email","http.postbuffer","http.https://git.example.version","http.lowspeedlimit",
        "lfs.repositoryformatversion","lfs.https://git.example/me/app.git/info/lfs.access","lfs.https://git.example.locksverify","fetch.prune","push.default","protocol.version","protocol.ext.allow","submodule.lib.url"];
    expect(keys(ordinary.map(key => [key,"x"]))).toEqual([]);
    expect(keys([["credential.helper",""]])).toEqual([]);
});

it("asks about everything that Git LFS starts a program with, also its arguments, which it gives to a shell", () => {
    for (const key of ["lfs.customtransfer.x.path","lfs.customtransfer.x.args","lfs.standalonetransferagent",
        "lfs.https://git.example/me/app.git.standalonetransferagent","lfs.extension.x.clean","lfs.extension.x.smudge"]) expect(keys([[key,"x"]]),key).toEqual([key]);
    // Allowed once with other arguments.
    const path: [string,string] = ["lfs.customtransfer.x.path","agent"], args = "lfs.customtransfer.x.args";
    expect(asked([path,[args,"; touch x"]],[path,[args,"--fast"]])).toEqual([[args,"; touch x"]]);
    expect(keys([["lfs.customtransfer.x.concurrent","false"],["lfs.customtransfer.x.direction","both"]])).toEqual([]);
});

it("names what is asked about without any login, and tells two logins apart", () => {
    const secret = "S3CRET", own: [string,string][] = [
        ["http.proxy","http://me:" + secret + "@proxy.example:1"],["http.proxy","me:" + secret + "@proxy.example:2"],["http.proxy","http://me:a\\@" + secret + "@proxy.example:3"],
        ["http.extraheader","Authorization: Basic " + secret],["http.extraheader",secret],
        ["url.https://" + secret + "@git.example/.insteadof","https://git.example/"],["http.https://me:" + secret + "@git.example.sslverify","false"],
        ["fetch.bundleuri","https://files.example/b?token=" + secret + "&x=1"],["credential.https://git.example.oauthclientsecret",secret],
        ["credential.helper","!f() { echo username=me; echo \"password=" + secret + "\"; }; f"],["core.sshcommand","fetch-key https://me:" + secret + "@keys.example/"]];
    const shown = asked(own);
    expect(shown).toHaveLength(own.length);
    expect(JSON.stringify(shown)).not.toContain(secret);
    expect(shown.map(([key,value]) => key + " = " + value)).toEqual([
        "http.proxy = http://•••@proxy.example:1","http.proxy = •••@proxy.example:2","http.proxy = http://•••@proxy.example:3",
        "http.extraheader = Authorization: •••","http.extraheader = •••",
        "url.https://•••@git.example/.insteadof = https://git.example/","http.https://•••@git.example.sslverify = false",
        "fetch.bundleuri = https://files.example/b?token=•••&x=•••","credential.https://git.example.oauthclientsecret = •••",
        "credential.helper = !f() { echo username=me; echo \"password=•••\"; }; f","core.sshcommand = fetch-key https://•••@keys.example/"]);
    const id = (value: string) => commandsId(asked([["http.extraheader","Authorization: " + value]]));
    expect(id("a")).not.toBe(id("b"));
    // Whatever could run stays visible.
    for (const command of ["!password=ls; $password","!echo password=$(touch x)","!x://a;rm@b","!echo password=`id`","!echo password=x|sh"])
        expect(asked([["credential.helper",command]])[0][1].replace("•••","x")).toBe(command);
    expect(asked([["credential.helper","!password=ls; $password"]])[0][1]).toContain("password=ls");
});

it("keeps the order of the programs that give a login, and one that comes twice", () => {
    const listed = [["credential.helper","x"],["credential.https://a.example.helper","y"],["credential.helper",""],["credential.helper","x"]].map(([key,value]) => `global\0${key}\n${value}\0`).join("");
    expect(ownPrograms(settingsFrom(listed))).toEqual([["credential.helper",""],["credential.helper","x"],["credential.https://a.example.helper","y"],["credential.helper",""],["credential.helper","x"]]);
});

it("shows settings and output of any length without delay", () => {
    const many = (piece: string) => piece.repeat(Math.ceil(200_000 / piece.length)), began = performance.now();
    asked([["http.proxy",many("?")],["credential.helper","!" + many("echo ")]]);
    redact(many("a"));
    const directory = join(box.home,"other"), path = join(box.home,"place");
    mkdirSync(directory); mkdirSync(path);
    const own = (config: string) => { writeFileSync(join(directory,"config"),config); return unaskedPlace(path,directory,directory); };
    own(many("\n"));
    expect(performance.now() - began).toBeLessThan(5000);
    expect(own("[core]\r\n\tworktree = \"" + path.replaceAll("\\","/") + "\"  \r\n")).toEqual([]);
    expect(own("[core]\n\tworktree = " + directory + "\n")).toHaveLength(1);
    expect(asked([["http.proxy","http://a/?x=1&?y=2"]])[0][1]).toBe("http://a/?x=•••&?y=•••");
    expect(redact("push to https://me:pw@a.example/x failed")).toBe("push to https://a.example/x failed");
    expect(redact("fatal: '//me:pw@a.example/x' failed")).toBe("fatal: '//a.example/x' failed");
});

it("says that a remote wants a login, and that it does not know a server, apart from a remote that is not there", async () => {
    const web = createServer((_,res) => res.writeHead(401,{"www-authenticate":"Basic realm=x"}).end());
    await new Promise<void>(done => web.listen(0,"127.0.0.1",done));
    const gone = "http://127.0.0.1:1/app.git";
    try {
        box.git("commit","-q","--allow-empty","-m","a");
        box.git("remote","add","origin",`http://127.0.0.1:${(web.address() as AddressInfo).port}/app.git`);
        for (const ask of [() => f.go(fetch),() => f.preview(push)])
            expect(await ask().catch(e => e)).toMatchObject({code:"login-required",message:expect.stringContaining("로그인"),details:{output:expect.stringContaining("Username")}});
        box.git("remote","set-url","origin",gone);
        expect([await code(f.go(fetch)),await code(f.preview(push))]).toEqual(["fetch-failed","remote-unreachable"]);
    } finally { web.close(); }
    expect(connectionProblem("Host key verification failed.\nfatal: Could not read from remote repository.")).toBe("host-unknown");
    expect(connectionProblem("me@host: Permission denied (publickey).")).toBe("login-required");
    expect(connectionProblem("fatal: '/work/authentication failed' does not appear to be a git repository")).toBeUndefined();
});
