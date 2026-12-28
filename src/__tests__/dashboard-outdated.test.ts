import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardFeature } from "../dashboard/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Two windows with the same settings. The older one must not undo what the newer one saved. */
let home: string, call: (name: string, input?: object) => Promise<any>;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    const fail = (error: unknown) => { throw error; };
    const context = {projects:nativeProjects(),events:createEvents(Date.now,fail),services:{},report:fail,origin:() => ""};
    const {actions} = createDashboardFeature(context as unknown as FeatureContext);
    call = async (name,input = {}) => { const {input:schema,run} = actions![name]; return await run(schema.parse(input) as never); };
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const doc = (id: string, title: string) => ({schemaVersion:1,id,columns:12,title,widgets:[]});
const save = async (id: string, title: string, base = 0) => (await call("dashboardSave",{kind:"dashboard",id,base,doc:doc(id,title)})).revision as number;
const titles = async () => Object.fromEntries((await call("settingsExport")).file.dashboards.map((d: {id: string; title: string}) => [d.id,d.title]));

it("removes only the version of a dashboard that the user saw", async () => {
    const old = await save("one","first"), latest = await save("one","second",old);
    await expect(call("dashboardRemove",{kind:"dashboard",id:"one",base:old})).rejects
        .toMatchObject({code:"changed",details:{revision:latest,doc:{title:"second"}}});
    expect(await titles()).toEqual({one:"second"});
    await call("dashboardRemove",{kind:"dashboard",id:"one",base:latest});
    expect(await titles()).toEqual({});
});

it("imports nothing at all if one of the reviewed dashboards was changed, added or removed since", async () => {
    await save("one","mine");
    const two = await save("two","mine");
    const file = {version:2,dashboards:["one","two","three"].map(id => doc(id,"imported")),layouts:[]};
    const review = async () => {
        const {documents} = await call("settingsReview",{file});
        return {documents:documents.map(({kind,doc:reviewed,revision,used}: any) => ({kind,doc:reviewed,revision,used}))};
    };
    const refused = async (request: object) => expect(call("settingsApply",request)).rejects.toMatchObject({code:"changed"});

    let seen = await review();
    const next = await save("two","newer",two);
    await refused(seen);
    expect(await titles()).toEqual({one:"mine",two:"newer"});

    seen = await review();
    const three = await save("three","newer");
    await refused(seen);
    await call("dashboardRemove",{kind:"dashboard",id:"three",base:three});

    seen = await review();
    await call("dashboardRemove",{kind:"dashboard",id:"two",base:next});
    await refused(seen);
    expect(await titles()).toEqual({one:"mine"});

    expect(await call("settingsApply",await review())).toEqual({written:3,chosen:[]});
    expect(await titles()).toEqual({one:"imported",two:"imported",three:"imported"});
});

it("uses the imported arrangement at once where the user had none, the one that was in use before, and leaves an own one alone", async () => {
    const layout = (id: string) => ({schemaVersion:1,id,title:id,root:{tabs:["session"]}});
    for (const id of ["a","b"]) await call("dashboardSave",{kind:"layout",id,base:0,doc:layout(id)});
    await call("dashboardSelect",{kind:"layout",id:"b"});
    const {file} = await call("settingsExport",{}), apply = async () => {
        const {documents} = await call("settingsReview",{file});
        return call("settingsApply",{documents:documents.map(({kind,doc:reviewed,revision,used}: any) => ({kind,doc:reviewed,revision,used}))});
    };
    for (const {id,revision} of (await call("dashboardList",{kind:"layout"})).items.filter((i: any) => !i.builtin)) await call("dashboardRemove",{kind:"layout",id,base:revision});
    expect(await apply()).toEqual({written:2,chosen:["layout"]});
    expect((await call("dashboardList",{kind:"layout"})).selected).toBe("b");
    // An arrangement that was not in use, or a file that does not tell, changes nothing on the screen.
    const remove = async () => { for (const {id,revision} of (await call("dashboardList",{kind:"layout"})).items.filter((i: any) => !i.builtin)) await call("dashboardRemove",{kind:"layout",id,base:revision}); };
    await call("dashboardSelect",{kind:"layout",id:"default"});
    const unused = (await call("settingsExport",{})).file;
    expect(unused.selected).toBeUndefined();
    await remove();
    const [reviewed] = (await call("settingsReview",{file:unused})).documents;
    expect(await call("settingsApply",{documents:[{kind:"layout",doc:reviewed.doc,revision:0}]})).toEqual({written:1,chosen:[]});
    expect((await call("dashboardList",{kind:"layout"})).selected).toBe("default");
    await remove();
    await apply();
    await call("dashboardSelect",{kind:"layout",id:"a"});
    expect(await apply()).toEqual({written:0,chosen:[]});
    expect((await call("dashboardList",{kind:"layout"})).selected).toBe("a");
});
it("keeps the built-in arrangement in use when the user changes it", async () => {
    const layout = (id: string) => ({schemaVersion:1,id,title:id,root:{tabs:["session"]}}), used = async () => (await call("dashboardList",{kind:"layout"})).selected;
    for (const id of ["a","b"]) await call("dashboardSave",{kind:"layout",id,base:0,doc:layout(id)});
    expect(await used()).toBe("default");
    await call("dashboardSave",{kind:"layout",id:"default",base:0,doc:layout("default")});
    expect(await used()).toBe("default");
    expect((await call("settingsExport",{})).file.selected).toEqual({layout:"default"});
});
