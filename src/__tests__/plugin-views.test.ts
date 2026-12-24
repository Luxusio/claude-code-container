import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServers, type Servers } from "../plugin/composition/servers.js";
import { isViewDomain, type Plugin } from "../plugin/domain/index.js";
import { startViews } from "../web/presentation/views.js";
import { pagesArriveOrSkip } from "./helpers/loopback.js";

const root = fileURLToPath(new URL("../../packages/plugin-sdk/example", import.meta.url));
const notes: Plugin = {name:"notes",title:"메모",version:"0.2.0",description:"",permissions:["session.read"],sessionState:"notes_sessions",skills:[],settings:[],provides:[],domains:[],automations:[],needs:[],server:"notes",
    views:[{id:"board",title:"메모",tool:"notes_open",place:["panel"]}],state:["notes://all"],
    servers:{notes:{type:"stdio",command:process.execPath,args:["${PLUGIN_ROOT}/server/main.mjs"],env:{},cwd:"${PLUGIN_ROOT}"}}};
let data: string, plugins: Servers, changes: string[];
beforeEach(() => {
    data = mkdtempSync(join(tmpdir(),"ccc-views-"));
    changes = [];
    plugins = createServers({enabled:project => project === "bare" ? [] : [{plugin:notes,root,revision:"1"}],space:() => "personal",data:() => data,report:() => undefined,changed:(plugin,uri) => changes.push(plugin + " " + uri)});
});
afterEach(async () => { await plugins.stop(); rmSync(data,{recursive:true,force:true}); });
const value = (result: unknown) => JSON.parse((result as {content: {text: string}[]}).content[0].text) as {revision: number; notes: {text: string; by?: string}[]};

it("opens a view with its document, first result and state", async () => {
    const {views,plugin} = plugins.views("home","notes"), opened = await views.open(plugin.views[0]);
    expect(opened.html).toContain("<!doctype html>");
    expect(opened).toMatchObject({state:["notes://all"],tool:{name:"notes_open"},domains:{}});
    expect(value(opened.result)).toEqual({revision:0,notes:[]});
    expect(await views.reading()).toEqual(["notes_list","notes_open"]);
});
it("lets a view change something, and tells every view of it once", async () => {
    const {views,plugin} = plugins.views("home","notes");
    await views.open(plugin.views[0]);
    await plugins.views("blog","notes").views.open(plugin.views[0]);
    await views.change("notes_add",{text:"one"},crypto.randomUUID());
    expect(value(await views.ask("notes_open",{}))).toMatchObject({revision:1,notes:[{text:"one"}]});
    await vi.waitFor(() => expect(changes).toEqual(["notes notes://all"]));
    await views.change("notes_clear",{revision:1},crypto.randomUUID());
    expect(await views.change("notes_clear",{revision:1},crypto.randomUUID())).toMatchObject({isError:true});
});
it("refuses what a view may not do", async () => {
    const {views} = plugins.views("home","notes");
    await expect(views.ask("notes_add",{text:"x"})).rejects.toMatchObject({code:"not-allowed"});
    await expect(views.change("notes_sessions",{},crypto.randomUUID())).rejects.toMatchObject({code:"not-allowed"});
    await expect(views.read("notes://none")).rejects.toMatchObject({code:"plugin-error"});
    await expect(views.open({id:"x",title:"x",tool:"notes_add",place:["panel"]})).rejects.toMatchObject({code:"manifest-invalid"});
    expect(() => plugins.views("bare","notes")).toThrow(expect.objectContaining({code:"plugin-stopped"}));
});
it("knows only complete addresses of other computers", () => {
    expect(["https://api.example.com","wss://a.example.com:8443","https://*.example.com"].every(isViewDomain)).toBe(true);
    for (const wrong of ["http://example.com","https://localhost","https://a.localhost","https://127.0.0.1","https://*","*","https:","'unsafe-eval'","https://example.com; script-src *","https://example.com/path"])
        expect(isViewDomain(wrong),wrong).toBe(false);
});
it("serves nothing but the empty frame, with the declared addresses alone", async context => {
    await pagesArriveOrSkip(context);
    const views = await startViews(undefined,() => "http://127.0.0.1:1");
    try {
        const answer = await fetch(views.address({connectDomains:["https://api.example.com"]})), policy = answer.headers.get("content-security-policy")!;
        expect(policy).toContain("default-src 'none'");
        expect(policy).toContain("connect-src https://api.example.com;");
        expect(policy).toContain("frame-src 'none'");
        expect(policy).toContain("frame-ancestors http://127.0.0.1:1");
        expect((await fetch(views.origin + "/view?connect=" + encodeURIComponent("https://a.example.com; script-src *"))).headers.get("content-security-policy")).toContain("connect-src 'none'");
        for (const [path,method] of [["/","GET"],["/api","GET"],["/view","POST"]]) expect((await fetch(views.origin + path,{method})).status).toBe(404);
    } finally { await views.close(); }
});
