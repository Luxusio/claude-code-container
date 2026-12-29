import { readdirSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { permissions } from "../plugin/domain/index.js";
import { pluginServer } from "../plugin/adapters/server.js";
import { callerKey, parsePlugin, pluginApi, vendor, vendorFields } from "../plugin/domain/index.js";

/** Plugins as their authors published them. Never edit a published one: add the next version beside it. */
const published = fileURLToPath(new URL("./fixtures/plugins",import.meta.url));
const data = mkdtempSync(join(tmpdir(),"ccc-contract-"));
afterEach(() => rmSync(data,{recursive:true,force:true}));

/** API 0.2 is experimental, so it may change. A change must be made on purpose, here and in DESIGN__next-stage.md. */
it("offers plugins exactly the names of this contract", () => {
    expect({api:pluginApi,vendor,callerKey,fields:vendorFields,permissions}).toMatchInlineSnapshot(`
      {
        "api": "0.2",
        "callerKey": "io.github.luxusio.ccc/caller",
        "fields": [
          "api",
          "title",
          "platforms",
          "permissions",
          "settings",
          "main",
          "provides",
          "sessionState",
          "server",
          "views",
          "state",
          "domains",
          "automations",
          "needs",
        ],
        "permissions": [
          "project.read",
          "session.read",
          "session.events",
          "session.start",
          "session.provide",
          "git.read",
          "notice.write",
          "automation.start",
        ],
        "vendor": "io.github.luxusio.ccc",
      }
    `);
});
it.each(readdirSync(published))("still runs %s", async name => {
    const root = join(published,name);
    const plugin = parsePlugin(readdirSync(root,{recursive:true,withFileTypes:true}).filter(e => e.isFile()).map(e => {
        const path = join(e.parentPath,e.name);
        return {path:path.slice(root.length + 1).split(sep).join("/"),bytes:readFileSync(path)};
    }),"linux");
    for (const server of Object.values(plugin.servers)) {
        const running = pluginServer(server,{root,data},{report:() => undefined});
        try { expect((await (await running.connect()).listTools()).tools.map(t => t.name)).toContain(plugin.sessionState); }
        finally { await running.stop(); }
    }
});
it("a server that does not start says the last cause, and how it can be started again", async () => {
    const server = pluginServer({type:"stdio",command:"ccc-no-such-program",args:[],env:{},cwd:data} as never,{root:data,data},{report:() => undefined});
    for (let i = 0; i < 3; i++) await expect(server.connect()).rejects.toMatchObject({code:"activation-failed"});
    await expect(server.connect()).rejects.toMatchObject({code:"crashed",message:expect.stringMatching(/마지막 원인: .*이 컴퓨터에 없는 프로그램입니다: ccc-no-such-program.*껐다가 켜세요/)});
    await server.stop();
});
it("tells the last words of a server whole, whatever letter they end with", async () => {
    const server = pluginServer({type:"stdio",command:process.execPath,args:["-e",`process.stdin.once("data",d => console.log(JSON.stringify({jsonrpc:"2.0",id:JSON.parse(d).id,error:{code:1,message:"no access."}})))`],env:{},cwd:data} as never,{root:data,data},{report:() => undefined});
    for (let i = 0; i < 3; i++) await expect(server.connect()).rejects.toMatchObject({code:"activation-failed"});
    await expect(server.connect()).rejects.toThrow("no access. 원인을");
    await server.stop();
});
