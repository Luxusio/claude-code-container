import { expect, it, vi } from "vitest";
import { prepareRemoval, removal, type RemovalPorts } from "../../desktop/src/removal.js";
import { sessionsOf, type State } from "../../desktop/src/server.js";
import type { Prepared } from "../../desktop/src/containers.js";

/** `last`: which step ends the last program. */
function ports(last: "stop" | "endRest" | undefined, more: Partial<RemovalPorts> = {}) {
    let running = true, waited = 0;
    const steps: string[] = [], step = (name: string) => async () => { steps.push(name); if (name === last) running = false; };
    return {steps,waited:() => waited,all:{inUse:() => running,state:async () => ({sessions:[],owner:{state:"running"}}) as unknown as Awaited<ReturnType<RemovalPorts["state"]>>,end:async () => [],
        stop:step("stop"),endRest:step("endRest"),cleaning:async () => false,pause:async (time: number) => { waited += time; },now:() => waited,...more} satisfies RemovalPorts};
}

it("ends what sessions left running, so that CCC can be removed without a restart of the computer",async () => {
    const {all,steps} = ports("endRest");
    expect(await prepareRemoval(all)).toBe(removal.ready);
    expect(steps).toEqual(["stop","endRest"]);
});
it("ends nothing else when server and terminals were all",async () => {
    const {all,steps} = ports("stop");
    expect(await prepareRemoval(all)).toBe(removal.ready);
    expect(steps).toEqual(["stop"]);
});
it("says that a program still runs if it does not end, and only after a while",async () => {
    const {all,waited} = ports(undefined);
    expect(await prepareRemoval(all)).toBe(removal.busy);
    expect(waited()).toBeGreaterThanOrEqual(20000);
});
it("lets an ended session stop its container before the rest is ended",async () => {
    let looks = 40;
    const unfinished = vi.fn(async () => { /* told */ }), {all,steps,waited} = ports("endRest",{cleaning:async () => { expect(steps).toEqual(["stop"]); return looks-- > 0; },unfinished});
    expect(await prepareRemoval(all)).toBe(removal.ready);
    expect([steps,unfinished.mock.calls.length]).toEqual([["stop","endRest"],0]);
    expect(waited()).toBeGreaterThanOrEqual(40000);
});
it("goes on after a while and tells that a container may still run",async () => {
    const unfinished = vi.fn(async () => { /* told */ }), {all,steps,waited} = ports("endRest",{cleaning:async () => true,unfinished});
    expect(await prepareRemoval(all)).toBe(removal.ready);
    expect([steps,unfinished.mock.calls.length]).toEqual([["stop","endRest"],1]);
    expect(waited()).toBeLessThan(90000);
});
it("ends nothing while a session runs that the user wants to keep",async () => {
    const {all,steps} = ports("endRest",{state:async () => ({sessions:[{}]}) as unknown as Awaited<ReturnType<RemovalPorts["state"]>>,ask:async () => false});
    expect(await prepareRemoval(all)).toBe(removal.refused);
    const nobody = vi.fn(all.endRest);
    expect(await prepareRemoval({...all,ask:undefined,endRest:nobody})).toBe(removal.refused);
    expect(nobody).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
});
it.each(["silent","incompatible",undefined])("asks when nobody can tell whether sessions run, and ends nothing without an answer (%s)",async owner => {
    const unknown = async () => ({sessions:[],owner:owner && {state:owner}}) as unknown as Awaited<ReturnType<RemovalPorts["state"]>>;
    const {all,steps} = ports("stop",{state:unknown}), asked = vi.fn(async () => false);
    expect(await prepareRemoval(all)).toBe(removal.refused);
    expect(await prepareRemoval({...all,ask:asked})).toBe(removal.refused);
    expect([asked.mock.calls,steps]).toEqual([[[[]]],[]]);
    expect(await prepareRemoval({...all,ask:async () => true})).toBe(removal.ready);
});
it("does not ask when the owner of the terminals was only busy for a moment",async () => {
    let looks = 0;
    const {all} = ports("stop",{state:async () => ({sessions:[],owner:{state:looks++ ? "absent" : "silent"}}) as unknown as Awaited<ReturnType<RemovalPorts["state"]>>});
    expect(await prepareRemoval(all)).toBe(removal.ready);
});
it("knows that no session runs only from the owner of the terminals",() => {
    const at = (state: string, sessions: object[] = []) => sessionsOf({sessions,owner:{state},login:"off"} as unknown as State);
    expect([at("running"),at("absent"),at("silent"),at("incompatible"),at("silent",[{}]),sessionsOf(undefined)]).toEqual(["none","none","unknown","unknown","running","unknown"]);
});
const box = {name:"shop"} as Prepared;
it("asks about containers that go on without a session, and stops them before the server that can do it",async () => {
    const {all,steps} = ports("stop"), asked = vi.fn(async () => "stop" as const);
    expect(await prepareRemoval({...all,prepared:async () => ({prepared:[box],unknown:[]}),askPrepared:asked,stopPrepared:async () => { steps.push("containers"); return []; }})).toBe(removal.ready);
    expect(asked).toHaveBeenCalledWith({prepared:[box],unknown:[]});
    expect(steps).toEqual(["containers","stop"]);
});
it("leaves them alone if the user wants that, or if nobody can be asked",async () => {
    const stopPrepared = vi.fn(async () => []), more = {prepared:async () => ({prepared:[box],unknown:[]}),stopPrepared};
    expect(await prepareRemoval({...ports("stop",more).all,askPrepared:async () => "leave"})).toBe(removal.ready);
    expect(await prepareRemoval(ports("stop",more).all)).toBe(removal.ready);
    expect(stopPrepared).not.toHaveBeenCalled();
});
it("changes nothing when the user cancels, also not the sessions they agreed to end",async () => {
    const end = vi.fn(async () => []), {all,steps} = ports("stop",{state:async () => ({sessions:[{}]}) as unknown as Awaited<ReturnType<RemovalPorts["state"]>>,ask:async () => true,end});
    expect(await prepareRemoval({...all,prepared:async () => ({prepared:[box],unknown:[]}),askPrepared:async () => "cancel"})).toBe(removal.refused);
    expect([steps,end.mock.calls.length]).toEqual([[],0]);
});
it("asks also when some could not be looked at, and tells of a container that did not stop",async () => {
    const unfinished = vi.fn(async () => { /* told */ }), asked = vi.fn(async () => "leave" as const), found = {prepared:[],unknown:["shop"]};
    expect(await prepareRemoval({...ports("stop",{unfinished}).all,prepared:async () => found,askPrepared:asked})).toBe(removal.ready);
    expect(asked).toHaveBeenCalledWith(found);
    expect(unfinished).not.toHaveBeenCalled();
    expect(await prepareRemoval({...ports("stop",{unfinished}).all,prepared:async () => ({prepared:[box],unknown:[]}),askPrepared:async () => "stop",stopPrepared:async left => left})).toBe(removal.ready);
    expect(unfinished).toHaveBeenCalledTimes(1);
});
