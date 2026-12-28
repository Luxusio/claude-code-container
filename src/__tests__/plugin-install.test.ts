import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copies, decodePackage, encodePackage } from "../plugin/adapters/copies.js";
import { checkRepository } from "../plugin/adapters/git-source.js";
import { compatible } from "../plugin/domain/index.js";
import { copySample, edit, serverWith, until, writePlugin } from "./helpers/plugins.js";
import { gitServer } from "./helpers/git-http.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
const cleanup: (() => unknown)[] = [];
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("GIT_CONFIG_NOSYSTEM","1"); vi.stubEnv("GIT_CONFIG_GLOBAL",join(home,"gitconfig")); });
afterEach(async () => {
    for (const end of cleanup.splice(0)) await end();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
function server() { const s = serverWith(); cleanup.push(() => s.feature.stop?.()); return s; }
const code = (v: string) => `export function activate(c) { c.register("steps",{id:"who",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => ${JSON.stringify(v)})(p)})}); }`;
const nothing = {permissions:[],provides:[],domains:[],main:false,servers:false};
const who = async (s: ReturnType<typeof serverWith>) => (await s.ask("test.one","who")).value;
async function upload(s: ReturnType<typeof serverWith>, content: string, name = "one.cccplugin") {
    const id = randomUUID();
    for (let i = 0; i * 90000 < content.length; i++) await s.call("pluginUpload",{upload:id,index:i,data:content.slice(i * 90000,(i + 1) * 90000)});
    return s.call("pluginInstallFile",{upload:id,name});
}

it("installs from a Git server without running anything of the repository, updates, and returns", async () => {
    const root = join(home,"repos"), work = join(home,"work"), proof = join(home,"proof");
    const git = (...args: string[]) => execFileSync("git",["-C",work,"-c","user.name=T","-c","user.email=t@t.test","-c","protocol.file.allow=always",...args],{stdio:"pipe",encoding:"utf8"});
    // Would run on a checkout: a filter from the user's own settings, and a hook folder.
    mkdirSync(join(home,"hooks"));
    for (const hook of ["post-checkout","reference-transaction","post-index-change"]) writeFileSync(join(home,"hooks",hook),"#!/bin/sh\necho hook >> '" + proof + "'\n",{mode:0o755});
    mkdirSync(work);
    git("init","-q","-b","main");
    writePlugin(work,code("git 1"),{},{".gitattributes":"*.txt filter=run\n","note.txt":"note","package.json":JSON.stringify({scripts:{install:"touch " + proof,postinstall:"touch " + proof}})});
    git("add","."); git("commit","-qm","one"); git("tag","v1");
    mkdirSync(root);
    execFileSync("git",["clone","-q","--bare",work,join(root,"ext.git")],{stdio:"pipe"});
    writeFileSync(join(home,"gitconfig"),`[core]\n\thooksPath = ${join(home,"hooks").replaceAll("\\","/")}\n[filter "run"]\n\tsmudge = sh -c 'echo filter >> ${proof.replaceAll("\\","/")}; cat'\n\trequired = true\n`);
    const http = await gitServer(root);
    cleanup.push(http.close);
    const s = server(), url = http.url + "/ext.git", requestId = randomUUID();
    // Its own temporary folder: other test files use the common one at the same time.
    const temporary = join(home,"tmp"); mkdirSync(temporary); for (const name of ["TMPDIR","TEMP","TMP"]) vi.stubEnv(name,temporary);
    const first = await s.call("pluginInstallGit",{url,ref:"v1",requestId});
    expect(first).toMatchObject({status:200});
    expect(first.plugins[0]).toMatchObject({state:"review",source:{type:"git",url,ref:"v1",commit:git("rev-parse","HEAD").trim()}});
    const asked = http.requests.length;
    await s.call("pluginInstallGit",{url,ref:"v1",requestId});
    expect(http.requests).toHaveLength(asked);
    await s.call("pluginApprove",{plugin:"test.one",revision:first.plugins[0].waiting!.revision,permissions:[]});
    expect(await who(s)).toBe("git 1");
    expect(existsSync(proof)).toBe(false);
    expect(readdirSync(temporary).filter(n => n.startsWith("ccc-"))).toEqual([]);

    // A moved tag is an update the user asked for.
    writePlugin(work,code("git 2"),{version:"1.1.0"});
    vi.stubEnv("GIT_CONFIG_GLOBAL","/dev/null");
    git("commit","-qam","two"); git("tag","-f","v1"); git("push","-qf",join(root,"ext.git"),"v1","main");
    vi.stubEnv("GIT_CONFIG_GLOBAL",join(home,"gitconfig"));
    const commits = git("rev-list","HEAD").trim().split("\n");
    await s.call("pluginReload",{plugin:"test.one"});
    // Looking for it runs nothing. The user sees what changed first.
    expect(await who(s)).toBe("git 1");
    const offered = await s.find("test.one");
    expect(offered).toMatchObject({state:"running",source:{commit:commits[1]},
        waiting:{version:"1.1.0",from:"1.0.0",base:expect.stringMatching(/^[a-f0-9]{64}$/),commit:commits[0],added:nothing,files:[{path:"main.mjs",change:"changed"},{path:"plugin.json",change:"changed"}]}});
    await s.call("pluginApprove",{plugin:"test.one",revision:offered.waiting!.revision,permissions:[]});
    expect(await who(s)).toBe("git 2");
    expect(await s.find("test.one")).toMatchObject({source:{commit:commits[0]}});
    const old = (await s.find("test.one")).versions.find(v => v.version === "1.0.0")!;
    await s.call("pluginRestore",{plugin:"test.one",revision:old.revision});
    expect(await who(s)).toBe("git 1");
    // The commit that runs, not the one that was read last.
    expect(await s.find("test.one")).toMatchObject({source:{url,ref:"v1",commit:commits[1]}});

    // An earlier confirmation is no answer to a check for updates either.
    await s.call("pluginReload",{plugin:"test.one"});
    expect(await who(s)).toBe("git 1");
    expect(await s.find("test.one")).toMatchObject({waiting:{version:"1.1.0"}});

    vi.stubEnv("GIT_CONFIG_GLOBAL","/dev/null");
    // Written by Git itself, because not every user of Windows may make a link.
    writeFileSync(join(home,"target"),"/etc/hosts");
    git("add","."); git("update-index","--add","--cacheinfo","120000," + git("hash-object","-w",join(home,"target")).trim() + ",link"); git("commit","-qm","link"); git("branch","linked"); git("push","-q",join(root,"ext.git"),"linked");
    expect(await s.call("pluginInstallGit",{url,ref:"linked",requestId:randomUUID()})).toMatchObject({status:400,code:"package-unsafe"});
    expect(await s.call("pluginInstallGit",{url,ref:"missing",requestId:randomUUID()})).toMatchObject({status:400,code:"repository-invalid",message:expect.stringContaining("이 브랜치나 태그가 없습니다: missing.")});
    execFileSync("git",["init","-q","--bare",join(root,"empty.git")],{stdio:"pipe"});
    expect(await s.call("pluginInstallGit",{url:http.url + "/empty.git",requestId:randomUUID()})).toMatchObject({status:400,message:expect.stringContaining("커밋이 없습니다")});
    expect(await who(s)).toBe("git 1");
});

it("installs a package file made on another computer, and refuses damage and unsafe paths", async () => {
    const s = server();
    await s.connect(copySample(join(home,"sample")));
    const [{id,active}] = await s.list();
    const {content,name} = await s.call("pluginExport",{plugin:id,revision:active}) as unknown as {content: string; name: string};
    expect(name).toBe("notes-1.0.0.cccplugin");
    await s.feature.stop?.();

    const other = temporaryHome();
    vi.stubEnv("HOME",other);
    const t = server();
    // After the server, whose programs work in there.
    cleanup.push(() => rmSync(other,{recursive:true,force:true}));
    const installed = await upload(t,content,name);
    expect(installed.plugins[0]).toMatchObject({state:"review",source:{type:"file",name},waiting:{revision:active}});
    await t.call("pluginApprove",{plugin:id,revision:active,permissions:installed.plugins[0].waiting!.permissions});
    expect(await t.service.get("steps",id + "/sentence")!.preview!({text:"x"},{signal:new AbortController().signal} as never)).toEqual({text:"기록: x"});
    expect(await t.call("pluginReload",{plugin:id})).toMatchObject({status:400,code:"unsupported"});

    const change = (edit: (value: {revision: string; files: {path: string; sha256: string; content: string}[]}) => void) => { const value = JSON.parse(content); edit(value); return JSON.stringify(value); };
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    expect(await upload(t,change(v => { v.files[0].content = Buffer.from("other").toString("base64"); }))).toMatchObject({status:409,code:"integrity",message:expect.stringContaining("파일을 다시 받으세요")});
    expect(await upload(t,change(v => { v.files[0].content = Buffer.from("other").toString("base64"); v.files[0].sha256 = sha("other"); }))).toMatchObject({status:409,code:"integrity"});
    expect(await upload(t,change(v => { v.files.pop(); }))).toMatchObject({status:409,code:"integrity"});
    for (const path of ["/etc/x","../x","a/../../x","a\\x","C:/x","a//x","./x","nul.js","x.","a\u0000b"])
        expect(await upload(t,change(v => { v.files[0].path = path; })),path).toMatchObject({status:400,code:"package-unsafe"});
    expect(await upload(t,"not json")).toMatchObject({status:400,code:"package-invalid"});
    expect(await t.call("pluginInstallFile",{upload:randomUUID(),name:"x"})).toMatchObject({status:400,code:"upload-incomplete"});
    // A new package of the same plugin is always shown first. The active one keeps running.
    const files = decodePackage(content).files.map(f => f.path === "plugin.json" ? {path:f.path,bytes:Buffer.from(Buffer.from(f.bytes).toString().replace('"version": "1.0.0"','"version": "1.1.0"'))} : f);
    expect((await upload(t,encodePackage(files))).plugins[0]).toMatchObject({state:"running",active,waiting:{version:"1.1.0",added:nothing}});
    const folder = join(other,"same");
    copySample(folder);
    expect(await t.call("pluginConnect",{path:folder})).toMatchObject({status:400,code:"duplicate"});
});

it("names the file of a plugin without a version, and a folder that is not there", async () => {
    const s = server(), folder = join(home,"one");
    writePlugin(folder,code("one"));
    edit(join(folder,"plugin.json"),text => { const {version:_version,...rest} = JSON.parse(text) as Record<string,unknown>; return JSON.stringify(rest); });
    await s.connect(folder);
    const [{id,active}] = await s.list();
    expect(await s.call("pluginExport",{plugin:id,revision:active})).toMatchObject({name:"test.one.cccplugin"});
    expect(await s.call("pluginConnect",{path:join(home,"none")})).toMatchObject({code:"folder-invalid",message:expect.stringContaining("폴더가 없습니다")});
});
it("gives the place of an upload that was given up to another one", async () => {
    const s = server(), begin = () => s.call("pluginUpload",{upload:randomUUID(),index:0,data:"x"});
    for (let n = 0; n < 3; n++) expect((await begin()).status).toBe(200);
    expect(await begin()).toMatchObject({code:"busy"});
    const now = Date.now();
    vi.spyOn(Date,"now").mockReturnValue(now + 20000);
    try { expect((await begin()).status).toBe(200); } finally { vi.mocked(Date.now).mockRestore(); }
});

const key = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n";
const secrets = {".env":"API_KEY=abc",".env.local":"A=1","config/prod.env":"A=1",".npmrc":"//r/:_authToken=x","id_ed25519":key,"tls/server.key":"x","tls/own.pem":key,"deploy":key,
    "credentials.json":"{}",".aws/config":"x","account.json":JSON.stringify({private_key:key}),
    "credentials.csv":"id,key","aws-credentials.csv":"id,key",".env-production":"A=1",".env_prod":"A=1","config/.env/production":"A=1","secrets/prod.json":"{}","credentials/token":"x",
    "aws.secret":"x","node_modules/x/credentials.json":"{}","node_modules/x/secrets":"x","node_modules/x/credentials.csv":"id,key",
    ".secrets":"x",".vault-token":"x",".s3cfg":"x",".my.cnf":"x","key.txt":"\n" + key,"noted.txt":"# mine\n" + key,"conf.yaml":"tls:\n  key: |\n    " + key.replaceAll("\n","\n    "),
    "conf.json":JSON.stringify({tls:key.replace("abc","A".repeat(64))})};
const harmless = {".env.example":"API_KEY=","tls/ca.pem":"-----BEGIN CERTIFICATE-----\n","id_ed25519.pub":"ssh-ed25519 x","lib/secrets.mjs":"export const header = '-----BEGIN PRIVATE KEY-----';",
    ".env-example":"A=","secrets/index.mjs":"","secrets/README.md":"```\n" + key + "```","texts.json":JSON.stringify({hint:"-----BEGIN PRIVATE KEY----- 로 시작하는 값"}),
    "node_modules/credentials/package.json":"{}","node_modules/one/secrets/list.json":"[]",
    // Programs and definitions, also in packages, where nobody can rename them.
    "lib/read-secret.sh":"","lib/credentials.py":"","secrets/scan.py":"","secrets/q.sql":"","bin/secret.ps1":"","api/credentials.proto":"","api/secret.graphql":"",
    "node_modules/g/v3/secret.proto":"","node_modules/x/lib/credentials.py":"","node_modules/x/lib/secrets.pem.gz":"","node_modules/x/secret.node":""};

it("keeps private files out of copies and packages, and says which ones", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),code("a"),{},{...secrets,...harmless});
    const kept = ["plugin.json","main.mjs",...Object.keys(harmless)].sort(), omitted = Object.keys(secrets).map(name => name.replace(/(\.aws|\.env)\/.+/,"$1/")).sort();
    await s.connect(folder);
    const {active,omitted:named} = await s.find("test.one") as unknown as {active: string; omitted: string[]};
    expect(named).toEqual(omitted);
    const copy = copies.directory("test.one",active);
    expect(readdirSync(copy,{recursive:true,withFileTypes:true}).filter(f => f.isFile()).map(f => join(f.parentPath,f.name).slice(copy.length + 1).replaceAll("\\","/")).sort()).toEqual(kept);
    // What the page lists before a package is saved is what the package holds.
    const listed = await s.call("pluginFiles",{plugin:"test.one",revision:active}) as unknown as {files: {path: string}[]};
    const {content} = await s.call("pluginExport",{plugin:"test.one",revision:active}) as unknown as {content: string};
    expect(listed.files.map(f => f.path).sort()).toEqual(kept);
    expect(decodePackage(content).files.map(f => f.path).sort()).toEqual(kept);
    // A package that somebody made by hand may hold them.
    const foreign = Object.entries({...secrets,...harmless}).map(([path,text]) => ({path,bytes:Buffer.from(text)}));
    expect(decodePackage(encodePackage(foreign)).files.map(f => f.path).sort()).toEqual(Object.keys(harmless).sort());
});

it("marks copied files whose names may stand for secrets, before the first start, in later copies and before saving", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),code("a"),{},{"api-token.json":"{}","lib/tokens.mjs":"","data.json":"{}",
        "secrets.sh":"export KEY=x","node_modules/x/secret.proto":""});
    const marked = (files: {path: string; doubtful: boolean}[]) => files.filter(f => f.doubtful).map(f => f.path);
    await s.call("pluginConnect",{path:folder});
    const {waiting} = await s.find("test.one");
    // A script is copied, because the plugin may need it, but it often sets such values.
    expect(marked(waiting!.files!)).toEqual(["api-token.json","secrets.sh"]);
    await s.call("pluginApprove",{plugin:"test.one",revision:waiting!.revision,permissions:[]});
    expect((await s.find("test.one")).doubtful).toEqual(["api-token.json","secrets.sh"]);
    // Copied without another review.
    writePlugin(folder,code("b"),{},{"config/passwords.txt":"x"});
    await until(async () => await who(s) === "b","the changed folder");
    const {active,doubtful} = await s.find("test.one");
    expect(doubtful.sort()).toEqual(["api-token.json","config/passwords.txt","secrets.sh"]);
    const {files} = await s.call("pluginFiles",{plugin:"test.one",revision:active}) as unknown as {files: {path: string; doubtful: boolean}[]};
    expect(marked(files).sort()).toEqual(["api-token.json","config/passwords.txt","secrets.sh"]);
});

it("refuses links, incompatible versions and unclear manifests before running anything", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),code("a"));
    mkdirSync(join(home,"elsewhere")); symlinkSync(join(home,"elsewhere"),join(folder,"linked"));
    expect(await s.call("pluginConnect",{path:folder})).toMatchObject({status:400,code:"package-unsafe"});
    rmSync(join(folder,"linked"));
    writePlugin(folder,code("a"),{api:"2.0"});
    expect(await s.call("pluginConnect",{path:folder})).toMatchObject({status:400,code:"incompatible"});
    expect(await s.list()).toEqual([]);
    // The name of the time before `plugin.json`: it is not read, but its author hears what to do.
    rmSync(join(folder,"plugin.json"));
    writeFileSync(join(folder,"ccc-extension.json"),"{}");
    expect(await s.call("pluginConnect",{path:folder})).toMatchObject({status:400,code:"folder-invalid",message:expect.stringContaining("옛 형식에서 옮기기")});
    expect([compatible("1.0","1.4"),compatible("1.5","1.4"),compatible("2.0","1.4")]).toEqual([true,false,false]);
    for (const url of ["https://user:pw@example.test/x.git","https://token@example.test/x.git","file:///etc","ext::sh -c id","--upload-pack=x","/tmp/x","https://-oProxy/x","ssh://-oProxyCommand=x/y","git@host:a b"]) expect(() => checkRepository(url),url).toThrow();
    expect(() => checkRepository("/home/me/my-plugin"),"a repository of this computer").toThrow("'폴더'에서 추가");
    for (const url of ["https://git.example.test/team/x.git","ssh://git@example.test:22/x","git@example.test:team/x.git"]) expect(() => checkRepository(url)).not.toThrow();
    for (const ref of ["my-plugin@1.2.0","v1.0.0+build","fix/#12","feature/x","0123abc"]) expect(() => checkRepository("https://a.test/x",ref),ref).not.toThrow();
    for (const ref of ["-x","a..b","a b","--exec=x","+x","x@{1}","a:b","^x","x.lock","*"]) expect(() => checkRepository("https://a.test/x",ref)).toThrow();
    await until(async () => (await s.list()).length === 0,"nothing installed");
});
