import type { Operations } from "@ccc/plugin-sdk";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkRequest } from "../adapters/core-operations.js";
import { readFolder } from "../adapters/copies.js";
import { pluginHost } from "../adapters/host.js";
import { defaultLimits, type Launcher } from "../adapters/process.js";
import { admit, isDoubtfulPath, parsePlugin } from "../domain/index.js";
import { createServers } from "./servers.js";

const project = "00000000-0000-4000-8000-000000000001", checkout = "00000000-0000-4000-8000-000000000002";
const session = "00000000-0000-4000-8000-000000000003", other = "00000000-0000-4000-8000-000000000004";
/** Stand in for the answers of CCC, so that code which waits for one can go on. Nothing is carried out. */
const examples: {[K in keyof Operations]: Operations[K]["output"]} = {
    "projects.list":[{id:project,name:"example",checkouts:[{id:checkout,state:"ready"}]}],
    "sessions.list":[{id:session,title:"Shell",state:"running",runtime:"shell"}],
    "git.summary":{head:"0".repeat(40),branch:"main",dirty:false},
    "sessions.start":{id:session},
    "notices.raise":{id:other},
    "tools.call":{content:[]},
    "automations.start":{run:other},
};

/** For authors: the same reading, manifest check, process and registration as in CCC, in a temporary folder.
 *  Resolves to whether the plugin can be used. */
export async function checkPlugin(folder: string, print: (line: string) => void, launcher?: Launcher): Promise<boolean> {
    const temporary = mkdtempSync(join(tmpdir(),"ccc-check-")), directory = join(temporary,"copy"), data = join(temporary,"data");
    const problems: string[] = [], answered = new Set<string>();
    let output = () => "";
    try {
        const {files,omitted} = await readFolder(resolve(folder)), manifest = parsePlugin(files,process.platform), {name,version,main} = manifest;
        print(name + " " + version);
        print("사본에 들어가는 파일 " + files.length + "개: " + files.map(f => f.path).join(", "));
        if (omitted.length) print("개인 파일이라 제외: " + omitted.join(", "));
        const doubtful = files.map(f => f.path).filter(isDoubtfulPath);
        if (doubtful.length) print("비밀 값이 없는지 확인하세요: " + doubtful.join(", "));
        mkdirSync(data);
        for (const {path,bytes} of files) {
            const file = join(directory,...path.split("/"));
            mkdirSync(dirname(file),{recursive:true});
            writeFileSync(file,bytes,{mode:0o400});
        }
        const problem = (_code: string, message: string) => { problems.push(message); };
        print("스킬: " + (manifest.skills.join(", ") || "없음"));
        if (manifest.automations.length) print("준비된 자동화: " + manifest.automations.map(a => a.id + " (빈칸: " + (a.blanks.map(b => b.title).join(", ") || "없음") + ")").join(", "));
        if (manifest.needs.length) print("함께 필요한 플러그인: " + manifest.needs.map(n => n.plugin).join(", "));
        if (Object.keys(manifest.servers).length) await checkServers();
        if (main !== undefined) await checkMain(main);

        /** Starts each server like a session does and opens each view. */
        async function checkServers() {
            const servers = createServers({enabled:() => [{plugin:manifest,root:directory,revision:"check"}],space:() => "check",data:() => data,
                report:error => { problems.push((error as Error).message); }});
            try {
                for (const server of Object.keys(manifest.servers)) print("도구 (" + server + "): " + (await servers.tools(project,name,server)).join(", "));
                for (const view of manifest.views) {
                    await servers.views(project,name).views.open(view);
                    print("화면: " + view.title);
                }
            } finally { await servers.stop(); }
        }
        async function checkMain(main: string) {
            const host = pluginHost({id:name,version,directory,data,main,launcher,definitions:manifest.settings,settings:{values:{},secrets:{}},limits:defaultLimits,
                secrets:() => [],prepare:async () => undefined,admit:items => admit(manifest,items),
                async call(operation,input) {
                    const {name} = checkRequest(manifest,operation,input);
                    if (!answered.has(name)) print("요청: " + name + " (실행하지 않고 예시 값으로 답합니다)");
                    answered.add(name);
                    return examples[name];
                },
                failure:error => ({code:"failed",message:(error as Error).message}),report:() => undefined,
                events:{contributions:() => undefined,problem,gaveUp:problem,idle:() => undefined}});
            output = host.output;
            try {
                for (const {kind,id,data} of await host.start()) print("등록: " + kind + " " + id + (typeof data.title === "string" ? " (" + data.title + ")" : ""));
            } finally { await host.stop(); }
        }
    } catch (error) { problems.push((error as Error).message); }
    finally { rmSync(temporary,{recursive:true,force:true}); }
    if (output()) print("출력:\n" + output().trimEnd());
    for (const problem of problems) print("문제: " + problem);
    if (problems.length && answered.size) print("CCC 대신 예시 값으로 답했습니다. 그 값 때문에 생긴 문제인지도 확인하세요.");
    print(problems.length ? "사용할 수 없습니다." : "사용할 수 있습니다.");
    return problems.length === 0;
}
