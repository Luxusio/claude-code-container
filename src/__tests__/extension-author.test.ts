import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkExtension } from "../extension/composition/check.js";
import { kinds, operations, permissions } from "../extension/domain/index.js";
import { copySample, extensionLauncher, serverWith, until, writeExtension } from "./helpers/extensions.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const root = fileURLToPath(new URL("../../",import.meta.url));
let home: string;
const cleanup: (() => unknown)[] = [];
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(async () => {
    for (const end of cleanup.splice(0)) await end();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
function server() { const s = serverWith(); cleanup.push(() => s.feature.stop?.()); return s; }
async function check(folder: string) {
    const lines: string[] = [], usable = await checkExtension(folder,line => { lines.push(line); },extensionLauncher);
    return {usable,text:lines.join("\n")};
}

it("the check for authors runs the shipped example and names what is wrong with others", async () => {
    const good = await check(copySample(join(home,"sample")));
    expect(good.text).toContain("등록: steps sentence");
    expect(good.usable,good.text).toBe(true);
    const bad = await check(writeExtension(join(home,"bad"),`console.log("before");
export async function activate(c) { await c.call("notices.raise",{title:"x",text2:1}); }`,
        {permissions:["notice.write"]},{".env":"A=1"}));
    expect(bad.usable).toBe(false);
    for (const part of ["개인 파일이라 제외: .env","key","kind (completed, failed)","text2","before"]) expect(bad.text).toContain(part);
    expect((await check(join(home,"none"))).text).toContain("ccc-extension.json 파일이 없습니다");
    // Nothing of it reaches the state of CCC.
    expect(existsSync(join(home,".ccc"))).toBe(false);
});

it("the check answers permitted requests while an extension starts, as CCC does", async () => {
    const requests = `const [p] = await c.call("projects.list"), [s] = await c.call("sessions.list",{project:p.id});
        const {branch} = await c.call("git.summary",{project:p.id,checkout:p.checkouts[0].id});
        const started = await c.call("sessions.start",{project:p.id,environment:"local",runtime:"shell",requestId:crypto.randomUUID()});
        const notice = await c.call("notices.raise",{key:"k",kind:"completed",title:"t",project:p.id,session:s.id});
        const {run} = await c.call("automations.start",{rule:"r",requestId:"1"});`;
    const permitted = {permissions:["project.read","session.read","git.read","session.start","notice.write","automation.start"]};
    const good = await check(writeExtension(join(home,"good"),`export async function activate(c) { ${requests}
        c.register("queries",{id:[branch,started.id && notice.id && run ? "all" : "none"].join("-"),run:async () => 1}); }`,permitted));
    expect(good.usable,good.text).toBe(true);
    expect(good.text).toContain("등록: queries main-all");
    for (const name of Object.keys(operations)) expect(good.text).toContain("요청: " + name);
    // A failure after an example answer is still one, but the author hears of the example.
    const failing = await check(writeExtension(join(home,"failing"),`export async function activate(c) {
        const mine = (await c.call("projects.list")).find(p => p.name === "mine"); mine.id; }`,permitted));
    expect(failing.usable).toBe(false);
    expect(failing.text).toContain("예시 값으로 답했습니다");
    const refused = await check(writeExtension(join(home,"refused"),`export async function activate(c) { await c.call("projects.list"); }`));
    expect(refused.usable).toBe(false);
    expect(refused.text).toContain("project.read 권한이 필요합니다");
    expect(refused.text).not.toContain("예시 값");
});

it("the example and typical calls fit the published types, and mistakes do not", () => {
    const folder = join(home,"author");
    copySample(join(folder,"extension"));
    mkdirSync(join(folder,"node_modules/@ccc"),{recursive:true});
    mkdirSync(join(folder,"node_modules/@types"));
    symlinkSync(join(root,"packages/extension-sdk"),join(folder,"node_modules/@ccc/extension-sdk"));
    symlinkSync(join(root,"node_modules/@types/node"),join(folder,"node_modules/@types/node"));
    const wrong = {
        call:`context.call("notices.raise",{title:"x"})`,name:`context.call("notices.rise",{})`,
        secret:`context.register("widgets",{id:"w",title:"w",minimum:[1,1],settings:[{key:"t",title:"t",type:"secret"}],source:{page:"p.html"}})`,
    };
    const file = (name: string, line: string) => {
        const path = join(folder,"extension",name + ".mjs");
        writeFileSync(path,`/** @param {import("@ccc/extension-sdk").ExtensionContext} context */\nexport async function activate(context) { ${line}; }\n`);
        return path;
    };
    const fine = file("fine",`const [p] = await context.call("projects.list");
        await context.call("sessions.start",{project:p.id,environment:"local",runtime:"shell",requestId:crypto.randomUUID()})`);
    const files = [join(folder,"extension/main.mjs"),fine,...Object.entries(wrong).map(([name,line]) => file(name,line))];
    const program = ts.createProgram(files,{allowJs:true,checkJs:true,strict:true,noEmit:true,skipLibCheck:true,target:ts.ScriptTarget.ES2022,
        module:ts.ModuleKind.NodeNext,types:["node"],typeRoots:[join(folder,"node_modules/@types")]});
    const failing = new Set(ts.getPreEmitDiagnostics(program).map(d => d.file!.fileName.split("/").at(-1)!.split(".")[0]));
    expect([...failing].sort()).toEqual(Object.keys(wrong).sort());
});

it("everything the guide for authors names is shipped", () => {
    const guide = readFileSync(join(root,"doc/extension/GUIDE__extensions.md"),"utf8");
    const {files} = JSON.parse(readFileSync(join(root,"package.json"),"utf8")) as {files: string[]};
    expect(files).toContain("doc/extension/GUIDE__extensions.md");
    // It is read in two places, so a relative link would be wrong in one of them.
    expect([...guide.matchAll(/\]\((?!https?:|#)([^)]+)\)/g)].map(m => m[1])).toEqual([]);
    for (const name of ["check.mjs","example"]) {
        expect(guide).toContain(name);
        expect(existsSync(join(root,"packages/extension-sdk",name))).toBe(true);
    }
    for (const name of [...Object.keys(operations),...permissions,...kinds]) expect(guide).toContain("`" + name + "`");
});

it("a failed start names the file, line and cause, and keeps what that version printed", async () => {
    const s = server(), folder = writeExtension(join(home,"one"),`console.log("old version"); export function activate() {}`);
    await s.connect(folder);
    const failing = async (main: string, files: Record<string,string>, message: RegExp) => {
        writeExtension(folder,main,{},files);
        await until(async () => message.test((await s.find("test.one")).problem?.message ?? ""),String(message),8000)
            .catch(async error => { throw new Error((error as Error).message + ", got " + (await s.find("test.one")).problem?.message); });
        return s.find("test.one");
    };
    const thrown = await failing(`import { run } from "./lib/work.mjs";
export function activate() { console.log("before the error"); run(); }`,
        {"lib/work.mjs":"export function run(v) {\n    return v.name;\n}"},/^lib\/work\.mjs:2 .*reading 'name'/);
    expect(thrown).toMatchObject({state:"running",output:expect.stringContaining("old version"),problem:{output:expect.stringContaining("before the error")}});
    expect(thrown.output).not.toContain("before the error");
    await failing(`import "./lib/work.mjs";\nexport function activate() {}`,
        {"lib/work.mjs":"const a = 1;\n\nlet b = ;\n"},/^lib\/work\.mjs:3 Unexpected token/);
    await failing(`export async function activate() {\n    await fetch("http://127.0.0.1:1/");\n}`,{"lib/work.mjs":""},/fetch failed \(.+\)/);
});

it("a failed query says its cause, and the output says where", async () => {
    const s = server();
    await s.connect(writeExtension(join(home,"one"),`
export function activate(c) {
    c.register("queries",{id:"net",run:async () => { throw new Error("no answer",{cause:new Error("connect ECONNREFUSED 127.0.0.1:9")}); }});
    c.register("queries",{id:"meant",run:async () => { throw Object.assign(new Error("로그인하세요"),{code:"login",cause:new Error("inner")}); }});
}`));
    expect(await s.call("extensionQuery",{extension:"test.one",query:"net"})).toMatchObject({message:"no answer (connect ECONNREFUSED 127.0.0.1:9)"});
    expect(await s.call("extensionQuery",{extension:"test.one",query:"meant"})).toMatchObject({code:"login",message:"로그인하세요"});
    const {output} = await s.find("test.one");
    expect(output).toMatch(/main\.mjs:3/);
    expect(output).not.toContain("inner");
});

it("refuses a secret as a setting of a widget and names the right place", async () => {
    const s = server(), folder = writeExtension(join(home,"one"),`export function activate(c) {
        c.register("widgets",{id:"w",title:"W",minimum:[1,1],settings:[{key:"tok",title:"T",type:"secret"}],
            source:{page:"p.html"}}); }`,{capabilities:["widgets"]},{"p.html":"<p>"});
    await expect(s.connect(folder).then(({answer}) => answer)).resolves
        .toMatchObject({code:"contribution-refused",message:expect.stringMatching(/settings.*tok/)});
});

it("only CCC can say that a page belongs to an earlier version", async () => {
    const s = server();
    const {id} = await s.connect(writeExtension(join(home,"one"),`export function activate(c) {
        c.register("queries",{id:"q",run:async p => { throw Object.assign(new Error("mine"),{code:p.code}); }}); }`));
    const {active} = await s.find(id), ask = (revision: string, code: string) => s.call("extensionQuery",{extension:id,revision,query:"q",parameters:{code}});
    expect(await ask("0".repeat(64),"x")).toMatchObject({code:"extension-replaced"});
    expect(await ask(active!,"changed")).toMatchObject({code:"changed",message:"mine"});
    expect(await ask(active!,"extension-replaced")).toMatchObject({code:"failed",message:"mine"});
});
