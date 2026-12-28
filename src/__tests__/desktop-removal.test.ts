import { expect, it, vi } from "vitest";
import { prepareRemoval, removal, type RemovalPorts } from "../../desktop/src/removal.js";

/** `last`: which step ends the last program. */
function ports(last: "stop" | "endRest" | undefined, more: Partial<RemovalPorts> = {}) {
    let running = true, waited = 0;
    const steps: string[] = [], step = (name: string) => async () => { steps.push(name); if (name === last) running = false; };
    return {steps,waited:() => waited,all:{inUse:() => running,state:async () => ({sessions:[]}) as unknown as Awaited<ReturnType<RemovalPorts["state"]>>,end:async () => [],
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
