import { expect, it } from "vitest";
import { preparedContainers, stopPrepared } from "../../desktop/src/containers.js";

interface Box { project: string; checkout: string; profile: string; id: string; state: string; kept: boolean; sessions: {session?: string}[]; left?: string }
/** Answers as the actions in src/environment/presentation/feature.ts do. */
function server(boxes: Partial<Box>[], stops = true) {
    const all = boxes.map((box,i): Box => ({project:"p1",checkout:"c1",profile:"default",id:"id" + i,state:"running",kept:true,sessions:[],...box}));
    const asked: string[] = [];
    const seen = ({id,state,kept,sessions}: Box) => ({container:{id,state,kept},sessions,operation:{state:"done"}});
    const answers: Record<string,(p: Record<string,string>) => unknown> = {
        projectList:() => ({projects:[{id:"p1",name:"shop",checkouts:[{id:"c1",state:"ready"},{id:"gone",state:"missing"}]},{id:"p2",name:"blog",checkouts:[{id:"c2",state:"ready"}]}]}),
        environmentList:() => ({profiles:["default","work"]}),
        environmentOperation:p => ({operation:find(p) ? {state:"done"} : null}),
        environmentState:p => seen(find(p)!),
        environmentLeft:() => ({containers:all.filter(b => b.left && b.state === "running").map(b => ({name:b.left,path:"/old/" + b.left,...seen(b)}))}),
        environmentStop:p => stop(find(p)!,p),environmentStopLeft:p => stop(all.find(b => b.left === p.name)!,p),
    };
    const find = (p: Record<string,string>) => all.find(b => !b.left && b.project === p.project && b.checkout === p.checkout && b.profile === p.profile);
    const stop = (box: Box, {container,accepted}: Record<string,unknown>) => {
        if (container !== box.id || (accepted as string[]).length) throw new Error("changed");
        if (stops) box.state = "stopped";
        return {operation:"o"};
    };
    return {all,asked,ask:async <T>(action: string, params: object = {}) => { asked.push(action); return answers[action](params as Record<string,string>) as T; }};
}
const nothing = new Set<string>(), pause = async () => { /* no time passes */ };

it("finds the containers that go on without a session, also of folders that are gone",async () => {
    const {ask,asked} = server([{},{project:"p2",checkout:"c2",profile:"work"},{project:"p2",checkout:"c2",kept:false},{profile:"work",state:"stopped"},{left:"ccc-old"}]);
    expect((await preparedContainers(ask,nothing)).prepared.map(p => p.name).sort()).toEqual(["/old/ccc-old","blog · work","shop"]);
    expect(asked.filter(a => a === "environmentState")).toHaveLength(4);
});
it("counts one whose sessions end before, and none that a terminal still uses",async () => {
    const {ask} = server([{sessions:[{session:"s1"}]},{profile:"work",sessions:[{}]},{project:"p2",checkout:"c2",sessions:[{session:"s2"}]}]);
    expect((await preparedContainers(ask,new Set(["s1"]))).prepared.map(p => p.name)).toEqual(["shop"]);
});
it("stops them, once the ended sessions have left",async () => {
    const {ask,all} = server([{sessions:[{session:"s1"}]},{left:"ccc-old"}]), {prepared} = await preparedContainers(ask,new Set(["s1"]));
    let waits = 0;
    expect(await stopPrepared(prepared,async () => { if (++waits === 3) all[0].sessions = []; })).toEqual([]);
    expect(all.map(b => b.state)).toEqual(["stopped","stopped"]);
});
it("names those that did not stop, and never stops one that a session of a terminal took meanwhile",async () => {
    const stuck = server([{}],false), taken = server([{}]);
    expect((await stopPrepared((await preparedContainers(stuck.ask,nothing)).prepared,pause)).map(p => p.name)).toEqual(["shop"]);
    const {prepared} = await preparedContainers(taken.ask,nothing);
    taken.all[0].sessions = [{}];
    let time = 0;
    expect(await stopPrepared(prepared,async wait => { time += wait; },60000,() => time)).toHaveLength(1);
    expect([taken.all[0].state,taken.asked.includes("environmentStop")]).toEqual(["running",false]);
});
it("tells where it could not look, and still finds the others",async () => {
    const {ask} = server([{},{project:"p2",checkout:"c2"},{profile:"work",state:"unverified"},{left:"ccc-old"}]);
    const failing = (wrong: (action: string, params: object) => boolean) => <T>(action: string, params: object = {}) => wrong(action,params) ? Promise.reject<T>(new Error("no answer")) : ask<T>(action,params);
    const seen = async (wrong: (action: string, params: object) => boolean) => { const {prepared,unknown} = await preparedContainers(failing(wrong),nothing); return [prepared.map(p => p.name).sort(),unknown.sort()]; };
    expect(await seen((action,params) => action === "environmentState" && "project" in params && params.project === "p2")).toEqual([["/old/ccc-old","shop"],["blog","shop · work"]]);
    expect(await seen(action => action === "projectList")).toEqual([["/old/ccc-old"],["연결된 프로젝트"]]);
    expect(await seen(action => action === "environmentLeft")).toEqual([["blog","shop"],["shop · work","목록에 없는 폴더"]]);
});
it("does not wait longer than allowed for a server that hangs",async () => {
    const {ask} = server([{}]), {prepared} = await preparedContainers(ask,nothing), started = Date.now();
    const hangs = () => new Promise<never>(() => { /* no answer */ }), wait = (time: number) => new Promise(done => setTimeout(done,Math.min(time,50)));
    expect(await stopPrepared(Array.from({length:20},() => ({...prepared[0],again:hangs})),wait,300)).toHaveLength(20);
    expect(await stopPrepared([{...prepared[0],stop:hangs}],wait,300)).toHaveLength(1);
    expect((await preparedContainers(hangs,nothing,300)).unknown).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(3000);
});
