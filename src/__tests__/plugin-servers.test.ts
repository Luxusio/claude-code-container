import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copies } from "../plugin/adapters/copies.js";
import { endLeftovers, noteProgram, runningServers } from "../plugin/adapters/leftovers.js";
import { pluginServer, type RunningServer } from "../plugin/adapters/server.js";
import { placeSkills, type CliPlace } from "../plugin/adapters/skill-copies.js";
import { toolsOf } from "../plugin/adapters/tools.js";
import { checkPlugin } from "../plugin/composition/check.js";
import { createServers, type Enabled } from "../plugin/composition/servers.js";
import { parsePlugin, type LocalServer, type Plugin } from "../plugin/domain/index.js";
import { manifest, pluginLauncher, serverWith, until, writePlugin } from "./helpers/plugins.js";
import { alive, temporaryHome } from "./helpers/terminal-owner.js";

const windows = process.platform === "win32";
/** A small MCP server without the SDK. `tools` answers one page, and `also` runs at the start. */
const program = ({tools = `{tools:[{name:"where",inputSchema:{type:"object"}}]}`,call = "process.cwd()",subscribe = "send({id,result:{}})",also = ""} = {}) => `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = m => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...m}) + "\\n");
${also}
createInterface({input:process.stdin}).on("line",line => {
    const {id,method,params} = JSON.parse(line);
    if (method === "initialize") send({id,result:{protocolVersion:params.protocolVersion,capabilities:{tools:{},resources:{subscribe:true}},serverInfo:{name:"t",version:"1"}}});
    else if (method === "tools/list") send({id,result:${tools}});
    else if (method === "tools/call") send({id,result:{content:[{type:"text",text:String(${call})}]}});
    else if (method === "resources/subscribe") { ${subscribe} }
});
`;
const mcp = (server: object) => JSON.stringify({$schema:"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",mcpServers:{own:{type:"stdio",...server}}});
const bytes = (files: Record<string,string>) => Object.entries(files).map(([path,text]) => ({path,bytes:Buffer.from(text)}));

let home: string, root: string, data: string;
const cleanup: (() => unknown)[] = [];
beforeEach(() => {
    home = temporaryHome(); vi.stubEnv("HOME",home); root = join(home,"root"); data = join(home,"data");
    mkdirSync(root);
});
afterEach(async () => {
    for (const work of cleanup.splice(0).reverse()) await work();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
function start(text: string, change: Partial<LocalServer> = {}, place: object = {}, events: object = {}): RunningServer {
    writeFileSync(join(root,"server.mjs"),text);
    const server = pluginServer({type:"stdio",command:process.execPath,args:["${PLUGIN_ROOT}/server.mjs"],env:{},cwd:"${PLUGIN_ROOT}",...change},{root,data,...place},{report:() => undefined,...events});
    cleanup.push(() => server.stop());
    return server;
}
const said = (server: RunningServer) => server.use(async client => ((await client.callTool({name:"where"})).content as {text: string}[])[0].text);

describe("a program that the plugin brings itself", () => {
    const files = {"plugin.json":JSON.stringify(manifest({main:undefined,provides:undefined})),"mcp.json":mcp({command:"./bin/server.mjs"}),"bin/server.mjs":program({call:"'started'"})};
    it.skipIf(windows)("starts from a copy that an earlier CCC wrote without the right to execute", async () => {
        const all = bytes(files), revision = await copies.save("test.one",all), folder = copies.directory("test.one",revision);
        for (const path of Object.keys(files)) chmodSync(join(folder,path),0o400);
        const plugin = parsePlugin(all,process.platform);
        const servers = createServers({enabled:() => [{plugin,root:folder,revision,verify:() => copies.verify("test.one",revision)}],space:() => "personal",data:() => data,report:() => undefined});
        cleanup.push(() => servers.stop());
        expect(await servers.tools("p","test.one","own")).toEqual(["where"]);
    });
    it.skipIf(windows)("passes the check for authors as it runs in CCC", async () => {
        const lines: string[] = [], folder = writePlugin(join(home,"plugin"),"",{main:undefined,provides:undefined},{"mcp.json":files["mcp.json"],"bin/server.mjs":files["bin/server.mjs"]});
        expect(await checkPlugin(folder,line => { lines.push(line); },pluginLauncher),lines.join("\n")).toBe(true);
    });
});

describe("the skills of a plugin", () => {
    const plugin = {name:"tools",version:"1.0.0",description:"d",skills:["one"]} as unknown as Plugin, revision = "cd".repeat(32);
    const files = bytes({"skills/one/SKILL.md":"---\nname: one\n---\nRun ./scripts/x.sh","skills/one/scripts/x.sh":"#!/bin/sh\necho hi"});
    const place: CliPlace = {provider:"claude",environment:"local",profile:"default"};
    it.skipIf(windows)("can run their own scripts, also where an earlier CCC wrote them", async () => {
        const argument = await placeSkills(place,plugin,revision,files), script = join(argument,"skills/one/scripts/x.sh");
        expect(statSync(script).mode & 0o111).toBe(0o111);
        for (const path of readdirSync(argument,{recursive:true,withFileTypes:true})) if (path.isFile()) chmodSync(join(path.parentPath,path.name),0o644);
        await placeSkills(place,plugin,revision,files);
        expect(statSync(script).mode & 0o100).toBe(0o100);
    });
    it("reach every session that starts at the same time", async () => {
        const all = await Promise.all(Array.from({length:8},() => placeSkills(place,plugin,revision,files)));
        expect(new Set(all).size).toBe(1);
        expect(readdirSync(dirname(all[0]))).toEqual([revision.slice(0,16)]);
    });
});

describe("a server of a plugin", () => {
    it("works in a folder of its data that is made for it", async () => {
        const server = start(program(),{cwd:"${PLUGIN_DATA}/work/here"});
        expect(await said(server)).toMatch(/work[\\/]here$/);
    });
    it("cannot name a working folder that its files do not have", () => {
        const parse = (cwd: string) => parsePlugin(bytes({"plugin.json":JSON.stringify(manifest({main:undefined,provides:undefined})),"mcp.json":mcp({command:"node",cwd}),"bin/a.mjs":""}),"linux");
        expect(parse("./bin").servers.own).toMatchObject({cwd:"${PLUGIN_ROOT}/bin"});
        for (const cwd of ["./none","${PLUGIN_ROOT}/bin/a.mjs","./bi"]) expect(() => parse(cwd),cwd).toThrow("cwd");
    });
    it("leaves no compiled Python in its copy", async () => {
        expect(await said(start(program({call:"process.env.PYTHONDONTWRITEBYTECODE"})))).toBe("1");
        const own = start(program({call:"process.env.PYTHONDONTWRITEBYTECODE"}),{env:{PYTHONDONTWRITEBYTECODE:""}});
        expect(await said(own)).toBe("");
    });
    it("ends with every program that it started, also one that ignores the end", async () => {
        const pids = join(home,"pids");
        writeFileSync(join(root,"child.mjs"),`import { appendFileSync } from "node:fs";
process.on("SIGTERM",() => undefined);
appendFileSync(${JSON.stringify(pids)},process.pid + "\\n");
setInterval(() => undefined,1000);
${program().replace("#!/usr/bin/env node","")}`);
        writeFileSync(join(root,"outer.mjs"),`import { spawn } from "node:child_process"; spawn(process.execPath,[process.argv[2]],{stdio:"inherit"});`);
        const server = start("",{args:["${PLUGIN_ROOT}/outer.mjs","${PLUGIN_ROOT}/child.mjs"]});
        await said(server);
        const pid = Number(readFileSync(pids,"utf8"));
        expect(alive(pid)).toBe(true);
        await server.stop();
        await vi.waitFor(() => { expect(alive(pid)).toBe(false); },2000);
    },20000);
    it.skipIf(windows)("is ended by the next CCC if one was killed, but no other program with its number", async () => {
        const at = Date.now(), args = ["-e","setInterval(() => undefined,1000)"], ended = (code: string) => {
            // `spawnSync` starts no group of its own.
            return Number(spawnSync(process.execPath,["-e",`const c = require("child_process").spawn(process.execPath,["-e",${JSON.stringify(code)}],{stdio:"ignore",detached:true}); c.on("exit",() => console.log(c.pid))`],{encoding:"utf8"}).stdout);
        }, gone = ended("");
        const [left,other,ofLiving] = [0,1,2].map(() => spawn(process.execPath,args,{detached:true,stdio:"ignore"}).pid!);
        // It has started a program and ended itself.
        const outer = ended(`require("child_process").spawn(process.execPath,${JSON.stringify(args)},{stdio:"ignore"}).unref()`);
        const isRunning = (group: number) => { try { process.kill(-group,0); return true; } catch { return false; } };
        try {
            expect(isRunning(outer)).toBe(true);
            runningServers().update(all => { all.push({pid:left,by:gone,at},{pid:other,by:gone,at:at - 3600_000},{pid:outer,by:gone,at},{pid:ofLiving,by:process.ppid,at}); });
            await endLeftovers();
            await vi.waitFor(() => { expect([left,outer,other,ofLiving].map(isRunning)).toEqual([false,false,true,true]); },2000);
            expect(runningServers().read().map(r => r.pid)).toEqual([ofLiving]);
        } finally { for (const pid of [left,other,ofLiving,outer]) try { process.kill(-pid,"SIGKILL"); } catch { /* ended */ } }
    });

    it("is written down as long as it runs", async () => {
        const server = start(program({call:"process.pid"}),{},{started:(pid: number) => noteProgram(pid,vi.fn())}), pid = Number(await said(server));
        expect(runningServers().read()).toEqual([{pid,by:process.pid,at:expect.any(Number)}]);
        await server.stop();
        await vi.waitFor(() => { expect(runningServers().read()).toEqual([]); },2000);
    });

    it("says what it printed when it does not start, without the secrets of the user", async () => {
        const server = start(`console.error("no module named x, key " + process.env.KEY); process.exit(1);`,{},{env:{KEY:"hidden-value"},secrets:() => ["hidden-value"]});
        await expect(server.connect()).rejects.toThrow(/no module named x, key \*\*\*/);
        expect(server.output()).toContain("no module named x, key ***");
    });
    it.skipIf(windows)("is over once the program itself ended, also while another one holds its output", async () => {
        const failed = vi.fn(), pids = join(home,"pids");
        // It leads a group of its own, so it does not end with the server.
        const also = `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
const kept = spawn(process.execPath,["-e","setTimeout(() => undefined,60000)"],{stdio:"inherit",detached:true}); kept.unref(); writeFileSync(${JSON.stringify(pids)},String(kept.pid));`;
        const server = start(program({call:"process.pid",also}),{},{},{failed}), first = Number(await said(server));
        const kept = Number(readFileSync(pids,"utf8"));
        cleanup.push(() => { process.kill(kept,"SIGKILL"); });
        process.kill(first,"SIGKILL");
        await vi.waitFor(() => { expect(failed).toHaveBeenCalledTimes(1); },4000);
        expect(Number(await said(server))).not.toBe(first);
    },20000);
    it("counts an end during the start as one, and starts again with the next use", async () => {
        const failed = vi.fn();
        const server = start(program({call:"process.pid",subscribe:"if (exists(mark)) process.exit(3); send({id,result:{}});",also:`import { existsSync as exists } from "node:fs"; const mark = ${JSON.stringify(join(home,"dies"))};`}),{},{},{failed});
        await server.follow("a://b");
        writeFileSync(join(home,"dies"),"");
        process.kill(Number(await said(server)),"SIGKILL");
        await vi.waitFor(() => { expect(failed).toHaveBeenCalledTimes(1); });
        await expect(server.connect()).rejects.toThrow("시작");
        expect(failed).toHaveBeenCalledTimes(2);
        rmSync(join(home,"dies"));
        expect(alive(Number(await said(server)))).toBe(true);
    });
    it.each([["the same page again",`{tools:[],nextCursor:"again"}`],["pages without an end",`{tools:[],nextCursor:String(Math.random())}`],["too many tools",`{tools:Array.from({length:600},(_,i) => ({name:"t" + i,inputSchema:{type:"object"}})),nextCursor:(params?.cursor ?? "") + "a"}`]])("cannot keep CCC reading its tools: %s", async (_name,tools) => {
        await expect(start(program({tools})).use(client => toolsOf(client,{} as Plugin))).rejects.toThrow("도구 목록");
    });
});

describe("a server on another computer", () => {
    it.each([404,400])("is reached again after it forgot the connection and says so with %i", async status => {
        let session = 0, known = "", calls = 0;
        const remote: Server = createServer((req,res) => {
            if (req.method !== "POST") return void res.writeHead(405).end();
            let text = "";
            req.on("data",(chunk: Buffer) => { text += chunk; }).on("end",() => {
                const {id,method,params} = JSON.parse(text) as {id?: number; method: string; params: {protocolVersion: string}};
                const answer = (result: object) => { res.writeHead(200,{"content-type":"application/json","mcp-session-id":known}).end(JSON.stringify({jsonrpc:"2.0",id,result})); };
                if (method === "initialize") { known = "s" + ++session; return answer({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"t",version:"1"}}); }
                if (req.headers["mcp-session-id"] !== known) return void res.writeHead(status).end();
                if (id === undefined) return void res.writeHead(202).end();
                calls++;
                answer({content:[{type:"text",text:known}]});
            });
        });
        await new Promise<void>(done => remote.listen(0,"127.0.0.1",done));
        cleanup.push(() => new Promise(done => { remote.close(done); remote.closeAllConnections(); }));
        const failed = vi.fn(), server = pluginServer({type:"streamable-http",url:`http://127.0.0.1:${(remote.address() as AddressInfo).port}/`,headers:{}},{root,data},{report:() => undefined,failed});
        cleanup.push(() => server.stop());
        expect(await said(server)).toBe("s1");
        known = "restarted";
        expect(await Promise.all([said(server),said(server)])).toEqual(["s2","s2"]);
        expect([calls,failed.mock.calls.length]).toEqual([3,0]);
    });
});

describe("the servers of all plugins", () => {
    const renamed = (name: string, server: string): Plugin => {
        const own = parsePlugin(bytes({"plugin.json":JSON.stringify(manifest({name,main:undefined,provides:undefined})),"mcp.json":mcp({command:"node",args:["${PLUGIN_ROOT}/server.mjs"]})}),"linux");
        return {...own,servers:{[server]:own.servers.own}};
    };
    it("tell of two servers with one name once, and again after a change", async () => {
        const failed = vi.fn(), enabled: Enabled[] = [{plugin:renamed("team.slack","team.slack"),root,revision:"1"},{plugin:renamed("team","slack"),root,revision:"1"}];
        const servers = createServers({enabled:() => enabled,space:() => "personal",data:() => data,report:() => undefined,failed});
        for (let n = 0; n < 5; n++) expect(servers.names("p")).toEqual(["team_slack"]);
        expect(failed).toHaveBeenCalledTimes(1);
        await servers.settle("team",enabled[1]);
        servers.names("p");
        expect(failed).toHaveBeenCalledTimes(2);
    });
    it("end where no project has the plugin any more, and stay in the other spaces", async () => {
        writeFileSync(join(root,"server.mjs"),program({also:`import { writeFileSync } from "node:fs"; writeFileSync(process.env.PLUGIN_DATA + "/pid",String(process.pid));`}));
        const own: Enabled = {plugin:renamed("notes","notes"),root,revision:"1"}, servers = createServers({enabled:() => [own],space:project => project === "office" ? "acme" : "personal",data:() => data,report:() => undefined});
        cleanup.push(() => servers.stop());
        await servers.tools("home","notes","notes"); await servers.tools("office","notes","notes");
        const pids = ["personal","acme"].map(space => Number(readFileSync(join(data,space,"notes","pid"),"utf8"))), running = () => pids.map(alive);
        await servers.settle("notes",own,"all");
        expect(running()).toEqual([true,true]);
        await servers.settle("notes",own,["office"]);
        expect(running()).toEqual([false,true]);
        await servers.settle("notes",own,[]);
        expect(running()).toEqual([false,false]);
    });
});

describe("an installed plugin", () => {
    const server = (limits?: object) => { const s = serverWith(limits); cleanup.push(() => s.feature.stop?.()); return s; };
    it("shows what its server printed", async () => {
        const s = server(), project = s.projects.open(home).project.id;
        const folder = writePlugin(join(home,"plugin"),"",{main:undefined,provides:undefined,views:[{id:"v",title:"V",tool:"where"}]},{"mcp.json":mcp({command:"node",args:["${PLUGIN_ROOT}/bin.mjs"]}),"bin.mjs":`console.error("missing setting"); process.exit(1);`});
        const {id} = await s.connect(folder);
        await s.call("pluginProjects",{plugin:id,projects:[project]});
        expect((await s.call("pluginAsk",{plugin:id,tool:"where",input:{},project})).message).toContain("missing setting");
        expect(await s.find(id)).toMatchObject({output:expect.stringContaining("missing setting") as string,problem:{message:expect.stringContaining("missing setting") as string}});
    });
    it("goes on when a trigger that it watches fails later", async () => {
        const s = server(), folder = writePlugin(join(home,"plugin"),`export function activate(c) { c.register("triggers",{id:"t",title:"T",settings:[],output:{},async watch() { await 0; throw new Error("no network"); }}); }`,{provides:["triggers"]});
        const {id} = await s.connect(folder), stop = new AbortController();
        cleanup.push(() => stop.abort());
        s.service.get("triggers",id + "/t")!.watch({},() => undefined,stop.signal);
        const {problem,state} = await until(async () => { const found = await s.find(id); return found.problem && found; },"the problem is told");
        expect(problem!.message).toContain("no network");
        expect(problem!.message).toContain("시작 조건 t");
        expect(state).toBe("running");
    });
});

it("says in the words of the user why a server did not start, with the output of that start alone", async () => {
    const server = start("console.error('no settings'); process.exit(3);");
    await expect(server.connect()).rejects.toMatchObject({code:"activation-failed",message:"플러그인 서버를 시작하지 못했습니다: 프로그램이 연결되기 전에 끝났습니다.\n마지막 출력: no settings"});
    await expect(server.connect()).rejects.toMatchObject({message:expect.stringMatching(/마지막 출력: no settings$/)});
    const remote = pluginServer({type:"streamable-http",url:"http://127.0.0.1:1/mcp",headers:{}},{root,data},{report:() => undefined});
    cleanup.push(() => remote.stop());
    await expect(remote.connect()).rejects.toMatchObject({message:expect.stringMatching(/서버에 연결하지 못했습니다: 127\.0\.0\.1:1 \(.+\)$/)});
});
