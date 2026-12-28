import { describe, expect, it } from "vitest";
import { createMacosVmLifecycleApplication, waitForMacosGuestHelperReadiness } from "../../../packages/device-lab/providers/application/lifecycle/macos-vm-lifecycle.mjs";
import { createMacosImageSnapshots } from "../../../packages/device-lab/providers/application/macos-image-snapshots.mjs";
import type { MacosImageSnapshotsPorts } from "../../../packages/device-lab/providers/ports/macos-image-snapshots.mjs";
import type { MacosVmLifecyclePorts, MacosVmDevice, MacosVmCommandResult, MacosVmNativeObservation, MacosVmStartBudget } from "../../../packages/device-lab/providers/ports/lifecycle/macos-vm-lifecycle.mjs";

function nativeLeaves(initial?:MacosVmDevice){
    let current=initial;const trace:string[]=[],fault={native:"raw claim failure"};
    const child={pid:71,unref(){expect(this).toBe(child);trace.push("unref");}};
    const plan={available:true,missing:[],selectedProvider:"tart",providerCommand:"/native/tart",providerInstance:"ccc-owner-unit",startCommand:{command:"/native/tart",args:["run","ccc-owner-unit"]},stopCommand:{command:"/native/tart",args:["stop","ccc-owner-unit"]}};
    const nativePlan={available:true,missing:[],selectedProvider:"tart",providerInstance:plan.providerInstance,stopAvailable:true,evidence:plan};
    const observe=(evidence:MacosVmCommandResult):MacosVmNativeObservation=>({ok:evidence.status===0,timedOut:evidence.signal==="SIGTERM",detail:evidence.stderr||evidence.stdout,evidence});
    const command=(_command:string|null,args:(string|null|undefined)[])=>{trace.push(args.join(" "));return {status:0,stdout:"raw out",stderr:"raw err"};};
    const ports:MacosVmLifecyclePorts<typeof child>={
        read(){trace.push("read");return current?[current]:[];},find(){trace.push("find");return current||null;},
        claim(device){trace.push("claim");current=device;return {ok:true};},
        transition(_id,expected,replacement){trace.push("transition");if(current!==expected)return {matched:false,found:Boolean(current),device:current!};current=replacement||undefined;return {matched:true,found:true,device:current!};},
        owner:()=>"owner",deviceId:()=>"unit",timestamp:()=>"2026-10-10T12:00:00.000Z",monotonicNow:()=>17.25,runtimeId:()=>"claim",
        validateSshKey:()=>({ok:true,path:null}),helperMetadata:()=>({}),
        providerPlan:()=>nativePlan,tartPlan:()=>({plan:nativePlan}),
        cloneInstance(_plan,source,target){return observe(command(null,["clone",source,target]));},
        deleteInstance(_plan,instance){return observe(command(null,["delete",instance]));},
        resizeInstance(_plan,instance,size){return observe(command(null,["resize",instance,JSON.stringify(size)]));},
        instanceState:()=>"unknown",
        stopInstance(value){return observe(command(null,["stop",value.providerInstance]));},
        launchProvider(){trace.push("spawn");return {child,startCommand:plan.startCommand};},async waitProviderStart(value){expect(value).toBe(child);trace.push("wait-start");return null;},
        async waitBoot(){trace.push("boot");return {ready:true,ip:"192.0.2.4"};},
        async waitGuestHelper(){trace.push("guest-helper");return {ok:true};},provisionHelper(){trace.push("provision");return {ok:true,skipped:true};},
        signalRecording(){trace.push("recording-signal");return {signaled:false,exited:true};},async waitRecordingExit(){trace.push("recording-wait");return true;},
        interruptGuestRecording(){trace.push("guest-recording-interrupt");},
    };
    return {ports,trace,fault,child,plan,nativePlan,command,observe,read:()=>current,replace:(value:MacosVmDevice)=>{current=value;}};
}
function startLeaves() {
    const f = nativeLeaves({ id: "unit", status: "stopped", provider: "tart", ssh: { user: "guest" } });
    let elapsed = 17.25, wall = Date.parse("2026-10-10T12:00:00.000Z");
    f.ports.monotonicNow = () => elapsed;
    f.ports.timestamp = () => new Date(wall).toISOString();
    return { ...f, advance: (milliseconds: number) => { elapsed += milliseconds; }, shiftWall: (milliseconds: number) => { wall += milliseconds; } };
}

describe("macOS helper readiness allowance", () => {
    it("bounds retries and their final delay by the supplied remaining allowance, retaining the last observation", async () => {
        let remaining = 900;
        const first = { ok: false, error: "temporary-first" }, last = { ok: false, error: "temporary-last", provisioning: { attempt: 2 } };
        const attempts: number[] = [], delays: number[] = [];
        const result = await waitForMacosGuestHelperReadiness({
            remainingMs: () => remaining,
            provision() {
                attempts.push(remaining);
                if (attempts.length === 1) { remaining -= 200; return first; }
                if (attempts.length === 2) { remaining -= 75; return last; }
                throw new Error("Provisioning must not run after the allowance expires");
            },
            retryable: () => true,
            delay(milliseconds) { delays.push(milliseconds); remaining -= milliseconds; },
        });
        expect(attempts).toEqual([900, 200]);
        expect(delays).toEqual([500, 125]);
        expect(result.kind).toBe("timeout");
        if (result.kind === "timeout") expect(result.last).toBe(last);
        expect(remaining).toBe(0);
    });

    it("returns the timely successful observation unchanged without classifying it as a failure", async () => {
        let remaining = 850, attempts = 0;
        const transient = { ok: false, error: "temporary" }, ready = { ok: true, provisioning: { status: "provisioned" } };
        const classified: unknown[] = [];
        const result = await waitForMacosGuestHelperReadiness({
            remainingMs: () => remaining,
            provision() { attempts++; if (attempts === 1) { remaining -= 100; return transient; } return ready; },
            retryable(observed) { classified.push(observed); return true; },
            async delay(milliseconds) { remaining -= milliseconds; },
        });
        expect(result.kind).toBe("observed");
        if (result.kind === "observed") expect(result.result).toBe(ready);
        expect(attempts).toBe(2);
        expect(classified).toEqual([transient]);
        expect(remaining).toBe(250);
    });
});

describe("direct macOS captured start allowance", () => {
    it.each([
        [undefined, 300000], [Number.NaN, 300000], [Number.POSITIVE_INFINITY, 300000],
        [-1, 1000], [0, 1000], [999, 1000], [1234.5, 1234.5], [700000, 700000], [1300000, 1200000],
    ])("waits for the boot within the normalized allowance: %s", async (raw, normalized) => {
        const f = startLeaves();
        let budget: MacosVmStartBudget | undefined;
        f.ports.waitBoot = async (plan, timeout, captured) => {
            expect(plan).toBe(f.nativePlan);
            expect(timeout).toBe(normalized);
            expect(captured.remainingMs()).toBe(normalized);
            budget = captured;
            return { ready: true, ip: "192.0.2.4" };
        };
        f.ports.waitGuestHelper = async (_device, captured) => {
            expect(captured).toBe(budget);
            expect(captured.remainingMs()).toBe(normalized);
            return { ok: true };
        };
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: raw })).toMatchObject({ kind: "completed" });
    });

    it.each([1, -1])("debits lookup, validation, claim, launch, settling, boot and helper despite wall jump %s", async direction => {
        const f = startLeaves(), find = f.ports.find, validate = f.ports.validateSshKey, transition = f.ports.transition;
        let found = false, claimed = false, captured: MacosVmStartBudget | undefined;
        f.ports.find = id => { if (!found) { found = true; f.advance(10); } return find(id); };
        f.ports.validateSshKey = path => { f.advance(20); return validate(path); };
        f.ports.transition = (...args) => { const result = transition(...args); if (!claimed) { claimed = true; f.advance(30); } return result; };
        f.ports.launchProvider = (_plan, _device, budget) => { expect(budget.remainingMs()).toBe(940); captured = budget; f.advance(40); return { child: f.child, startCommand: f.plan.startCommand }; };
        f.ports.waitProviderStart = async (_child, budget) => { expect(budget).toBe(captured); expect(budget.remainingMs()).toBe(900); f.advance(200); f.shiftWall(direction * 86400000); return null; };
        f.ports.waitBoot = async (_plan, timeout, budget) => {
            expect(timeout).toBe(1000); expect(budget).toBe(captured); expect(budget.remainingMs()).toBe(700);
            f.advance(100); return { ready: true, ip: "192.0.2.4" };
        };
        f.ports.waitGuestHelper = async (device, budget) => {
            expect(device.ssh?.host).toBe("192.0.2.4"); expect(budget).toBe(captured); expect(budget.remainingMs()).toBe(600);
            f.advance(50); return { ok: true, provisioning: { status: "provisioned" } };
        };
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toMatchObject({ kind: "completed" });
        expect(captured!.remainingMs()).toBe(550);
        expect(f.read()).toMatchObject({ status: "running", bootReady: true, runtime: { providerPid: 71 } });
        expect(f.read()?.runtime?.startedAt).toBe(direction === 1 ? "2026-10-11T12:00:00.000Z" : "2026-10-09T12:00:00.000Z");
    });

    it.each(["lookup", "validation", "claim"])("refuses launch when %s has exhausted the captured allowance", async stage => {
        const f = startLeaves();
        if (stage === "lookup") { const native = f.ports.find; f.ports.find = id => { f.advance(1000); return native(id); }; }
        if (stage === "validation") { const native = f.ports.validateSshKey; f.ports.validateSshKey = path => { f.advance(1000); return native(path); }; }
        if (stage === "claim") { const native = f.ports.transition; let calls = 0; f.ports.transition = (...args) => { const result = native(...args); if (++calls === 1) f.advance(1000); return result; }; }
        const result = await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 });
        expect(result).toMatchObject({ kind: "problem", value: { error: "macos-boot-not-ready" } });
        expect(f.trace).not.toContain("spawn"); expect(f.trace).not.toContain("boot"); expect(f.trace).not.toContain("guest-helper");
        expect(f.read()).toMatchObject({ status: "stopped" }); expect(f.read()?.runtime).toBeUndefined(); expect(f.read()?.lifecycle).toBeUndefined();
    });

    it.each(["launch", "settling"])("retains truthful runtime after %s exhausts the allowance", async stage => {
        const f = startLeaves();
        if (stage === "launch") f.ports.launchProvider = () => { f.advance(1000); return { child: f.child, startCommand: f.plan.startCommand }; };
        else f.ports.waitProviderStart = async () => { f.advance(1000); return null; };
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toMatchObject({ kind: "problem", value: { error: "macos-boot-not-ready" } });
        expect(f.read()).toMatchObject({ status: "starting", bootReady: false, runtime: { providerPid: 71, runtimeId: "claim" } });
        expect(f.read()?.lifecycle).toBeUndefined(); expect(f.trace).not.toContain("boot"); expect(f.trace).not.toContain("guest-helper"); expect(f.trace).not.toContain("stop ccc-owner-unit");
    });

    it.each([false, true])("handles native pre-spawn budget refusal without inventing a runtime or overwriting a successor: successor=%s", async replaced => {
        const f = startLeaves(), successor: MacosVmDevice = { id: "unit", status: "running", providerInstance: "successor", lifecycle: { runtimeId: "successor", operation: "start", claimedAt: "now" } };
        f.ports.launchProvider = (_plan, _device, budget) => { expect(budget.remainingMs()).toBe(1000); f.advance(1000); if (replaced) f.replace(successor); return null; };
        const result = await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 });
        expect(result?.kind).toBe("problem");
        if (replaced) expect(f.read()).toBe(successor);
        else { expect(result).toMatchObject({ value: { error: "macos-boot-not-ready" } }); expect(f.read()).toMatchObject({ status: "stopped" }); expect(f.read()?.lifecycle).toBeUndefined(); }
        expect(f.read()?.runtime).toBeUndefined(); expect(f.trace).not.toContain("wait-start"); expect(f.trace).not.toContain("stop ccc-owner-unit");
    });

    it("cannot grant running or bootReady authority from a late positive boot", async () => {
        const f = startLeaves();
        f.ports.waitBoot = async () => { f.advance(1000); return { ready: true, ip: "192.0.2.4" }; };
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toMatchObject({ kind: "problem", value: { error: "macos-boot-not-ready" } });
        expect(f.read()).toMatchObject({ status: "starting", bootReady: false, runtime: { providerPid: 71 } });
        expect(f.read()?.ssh?.host).toBeUndefined(); expect(f.read()?.lifecycle).toBeUndefined();
        expect(f.trace).not.toContain("guest-helper"); expect(f.trace).not.toContain("stop ccc-owner-unit");
    });

    it("retains timely running/boot facts when helper success arrives late", async () => {
        const f = startLeaves();
        f.ports.waitBoot = async () => { f.advance(100); return { ready: true, ip: "192.0.2.4" }; };
        f.ports.waitGuestHelper = async (_device, budget) => { expect(budget.remainingMs()).toBe(900); f.advance(900); return { ok: true }; };
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toMatchObject({ kind: "problem", value: { error: "macos-helper-readiness-timeout" } });
        expect(f.read()).toMatchObject({ status: "running", bootReady: true, ssh: { host: "192.0.2.4" }, runtime: { providerPid: 71 } });
        expect(f.read()?.lifecycle).toBeUndefined(); expect(f.trace).not.toContain("stop ccc-owner-unit");
    });

    it.each(["helper", "provider"])("retains an admitted native %s failure even when it consumes the remainder", async stage => {
        const f = startLeaves(), native = { status: 9, stdout: "partial", stderr: "native rejected" };
        if (stage === "provider") {
            const error = { kind: "native" as const, evidence: native };
            f.ports.waitProviderStart = async () => { f.advance(1000); return error; };
            expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toBe(error);
        } else {
            f.ports.waitGuestHelper = async () => { f.advance(1000); return { ok: false, error: "macos-helper-scp-failed", command: native }; };
            expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toMatchObject({ kind: "problem", value: { error: "macos-helper-scp-failed", command: native } });
        }
    });

    it.each(["before", "during"])("refuses successful completion when expiry occurs %s final CAS, retaining timely facts", async phase => {
        const f = startLeaves(), native = f.ports.transition;
        if (phase === "before") {
            f.ports.helperMetadata = () => { f.advance(1000); return {}; };
        } else f.ports.transition = (...args) => { const result = native(...args); if (args[2]?.lifecycle === undefined && args[2]?.bootReady === true) f.advance(1000); return result; };
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toMatchObject({ kind: "problem", value: { error: "macos-helper-readiness-timeout" } });
        expect(f.read()).toMatchObject({ status: "running", bootReady: true, runtime: { providerPid: 71 } });
        expect(f.read()?.lifecycle).toBeUndefined(); expect(f.trace).not.toContain("stop ccc-owner-unit");
    });

    it("does not finalize or stop a successor written during a late helper observation", async () => {
        const f = startLeaves(), successor: MacosVmDevice = { id: "unit", status: "running", providerInstance: "ccc-owner-unit", runtime: { runtimeId: "successor", providerPid: 99 }, lifecycle: { runtimeId: "successor", operation: "start", claimedAt: "now" } };
        f.ports.waitGuestHelper = async () => { f.advance(1000); f.replace(successor); return { ok: true }; };
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000 })).toMatchObject({ kind: "problem", value: { error: "owner-device-state-conflict" } });
        expect(f.read()).toBe(successor); expect(f.trace).not.toContain("stop ccc-owner-unit");
    });

    it.each([false, true])("keeps waitForBoot:false one-shot provisioning bounded without boot/helper waits: late=%s", async late => {
        const f = startLeaves();
        let provisions = 0;
        f.ports.provisionHelper = (_device, budget) => { expect(budget.remainingMs()).toBe(1000); provisions++; if (late) f.advance(1000); return { ok: true, skipped: true }; };
        const result = await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", bootTimeoutMs: 1000, waitForBoot: false });
        expect(result).toMatchObject(late ? { kind: "problem", value: { error: "macos-helper-readiness-timeout" } } : { kind: "completed" });
        expect(provisions).toBe(1); expect(f.trace).not.toContain("boot"); expect(f.trace).not.toContain("guest-helper");
        expect(f.read()).toMatchObject({ status: "running", bootReady: false, runtime: { providerPid: 71 } });
    });

    it.each([
        ["running", "running"], ["unknown", "running"], ["stopped", "stopped"], ["absent", "stopped"],
    ] as const)("turns nothing off after a start that failed: a machine found %s is recorded as %s", (found, status) => {
        const f = startLeaves();
        f.replace({ id: "unit", status: "starting", lifecycle: { runtimeId: "old", operation: "start", claimedAt: "2026-10-10T12:00:00.000Z", previousStatus: "stopped" } });
        f.ports.instanceState = () => found;
        expect(createMacosVmLifecycleApplication(f.ports).recoverStale("unit").error).toBeUndefined();
        expect(f.trace.filter(step => step.startsWith("stop "))).toEqual([]);
        expect(f.read()).toMatchObject({ status, bootReady: false });
        expect(f.read()?.lifecycle).toBeUndefined();
    });

    it.each([0, 999, 1000000])("recovers a claim its command left at age %s, since the caller holds the operation lock", age => {
        const f = startLeaves(), claimedAt = "2026-10-10T12:00:00.000Z";
        f.replace({ id: "unit", status: "starting", lifecycle: { runtimeId: "old", operation: "start", claimedAt } });
        f.shiftWall(age);
        f.ports.instanceState = () => "stopped";
        createMacosVmLifecycleApplication(f.ports).recoverStale("unit");
        expect(f.read()?.lifecycle).toBeUndefined();
        expect(f.read()).toMatchObject({ status: "stopped", lastLifecycleRecovery: { claimedAt, recoveredAt: new Date(Date.parse(claimedAt) + age).toISOString() } });
    });

    it("starts a machine that ended by itself", async () => {
        const f = startLeaves();
        f.replace({ ...f.read()!, status: "running", bootReady: true, runtime: { runtimeId: "old", providerPid: 5 } });
        f.ports.instanceState = () => "stopped";
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit" })).toMatchObject({ kind: "completed" });
        expect(f.trace).toContain("spawn");
        expect(f.read()).toMatchObject({ status: "running", runtime: { providerPid: 71 } });
    });

    it("finishes the start of a machine whose boot took too long, without a second launch", async () => {
        const f = startLeaves(), runtime = { runtimeId: "first", providerPid: 5 };
        f.replace({ ...f.read()!, status: "starting", bootReady: false, runtime });
        f.ports.instanceState = () => "running";
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit" })).toMatchObject({ kind: "completed" });
        expect(f.trace).not.toContain("spawn");
        expect(f.read()).toMatchObject({ status: "running", bootReady: true, runtime, ssh: { host: "192.0.2.4", hostFound: true } });
    });

    it("refuses to start again when the machine cannot be looked at", async () => {
        const f = startLeaves();
        f.replace({ ...f.read()!, status: "running" });
        expect(await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit" })).toMatchObject({ kind: "refused" });
        expect(f.trace).not.toContain("spawn");
    });

    it.each([
        { label: "one a start found", ssh: { user: "guest", host: "192.0.2.9", hostFound: true }, host: null },
        { label: "one of the user", ssh: { user: "guest", host: "mac.example" }, host: "mac.example" },
    ])("starts without waiting and keeps $label as it should", async ({ ssh, host }) => {
        const f = startLeaves(), used: unknown[] = [];
        f.replace({ ...f.read()!, ssh });
        f.ports.provisionHelper = device => { used.push(device.ssh?.host); return { ok: true, skipped: true }; };
        await createMacosVmLifecycleApplication(f.ports).start({ deviceId: "unit", waitForBoot: false });
        expect(used).toEqual([host]);
        expect(f.read()?.ssh?.host).toBe(host);
    });
});
function imagePorts(f:ReturnType<typeof nativeLeaves>):MacosImageSnapshotsPorts {
    return {...f.ports,snapshotId:()=>"snapshot-before",
        instanceState:()=>"unknown",
        stopInstance:plan=>f.ports.stopInstance(plan),
        deleteInstance:(plan,instance)=>f.ports.deleteInstance(plan,instance!),
        imageDiagnostic:observation=>observation.detail};
}
describe("macOS independent inward policy controls",()=>{
    it("issues one fresh native identity for every same-name normal and image creation",()=>{
        const f=nativeLeaves();
        const records=new Map<string,MacosVmDevice>();
        let sequence=0;
        f.ports.deviceId=()=>`macos-birth-${++sequence}`;
        f.ports.read=()=>[...records.values()];
        f.ports.find=id=>records.get(id||"")||null;
        f.ports.claim=device=>{records.set(device.id,device);return {ok:true};};
        f.ports.providerPlan=device=>({available:true,missing:[],selectedProvider:"tart",providerInstance:`ccc-owner-${device.id}`,stopAvailable:true,evidence:{...f.plan,providerInstance:`ccc-owner-${device.id}`}});
        f.ports.tartPlan=device=>({plan:f.ports.providerPlan(device)});
        const app=createMacosVmLifecycleApplication(f.ports);
        for (const create of [app.create,app.createImage]) {
            expect(create({backend:"macos-vm",name:"Same 名称",sourceImage:"base"})?.kind).toBe("completed");
            expect(create({backend:"macos-vm",name:"Same 名称",sourceImage:"base"})?.kind).toBe("completed");
        }
        expect([...records.keys()]).toEqual(["macos-birth-1","macos-birth-2","macos-birth-3","macos-birth-4"]);
        expect([...records.values()].map(device=>device.name)).toEqual(Array(4).fill("Same 名称"));
        expect(new Set([...records.values()].map(device=>device.providerInstance)).size).toBe(4);
        expect(sequence).toBe(4);
    });
    it.each(["create","createImage"] as const)("rejects caller deviceId in %s before entropy, storage or native calls",operation=>{
        const f=nativeLeaves();
        f.ports.deviceId=()=>{throw Error("caller IDs must be rejected before admission");};
        const result=createMacosVmLifecycleApplication(f.ports)[operation]({backend:"macos-vm",name:"Chosen",deviceId:"unit",sourceImage:"base",force:true});
        expect(result?.kind).toBe("refused");
        expect(f.trace).toEqual([]);
        expect(f.read()).toBeUndefined();
    });
    const unfit = [{sshUser:"-guest"},{sshUser:"guest name"},{sshHost:"-host",sshUser:"guest"},{sshHost:"host name",sshUser:"guest"}];
    it.each(unfit)("refuses a new machine with the SSH target %j before anything is made or stored",async target=>{
        const f=nativeLeaves(),app=createMacosVmLifecycleApplication(f.ports);
        const images=createMacosImageSnapshots(imagePorts(f),app);
        for(const create of [app.create,app.createImage,images.clone]) {
            expect((await create({backend:"macos-vm",name:"Unit",sourceImage:"base",...target}))?.kind).toBe("refused");
        }
        expect(new Set(f.trace)).toEqual(new Set(["read"]));
        expect(f.read()).toBeUndefined();
    });
    it.each([{user:"-guest",host:"192.0.2.4"},{user:"guest",host:"-host"}])("refuses to start a stored machine with the SSH target %j",async ssh=>{
        const stored:MacosVmDevice={id:"unit",status:"stopped",provider:"tart",ssh};
        const f=nativeLeaves(stored);
        expect((await createMacosVmLifecycleApplication(f.ports).start({deviceId:"unit"}))?.kind).toBe("refused");
        expect(f.trace).not.toContain("spawn");
        expect(f.read()).toBe(stored);
    });
    it("refuses an entropy collision without recovering or deleting the historical definition",()=>{
        const historical:MacosVmDevice={id:"unit",name:"Historical",status:"starting",provider:"tart",providerInstance:"ccc-owner-unit",lifecycle:{runtimeId:"old",operation:"start",claimedAt:"2020-01-01T00:00:00.000Z"}};
        const f=nativeLeaves(historical);
        const result=createMacosVmLifecycleApplication(f.ports).create({backend:"macos-vm",name:"Replacement",sourceImage:"base",force:true});
        expect(result?.kind).not.toBe("completed");
        expect(f.read()).toBe(historical);
        expect(f.trace).toEqual(["read"]);
    });

    it("retains clone and failed owned cleanup evidence without claiming the destination",()=>{
        const f=nativeLeaves();
        const primary=f.observe({status:null,stdout:"",stderr:"clone timed out",signal:"SIGTERM"});
        const cleanup=f.observe({status:9,stdout:"",stderr:"owned cleanup denied"});
        f.ports.cloneInstance=(_plan,source,target)=>{expect(source).toBe("base");expect(target).toBe("ccc-owner-unit");f.trace.push("clone");return primary;};
        f.ports.deleteInstance=(_plan,target)=>{expect(target).toBe("ccc-owner-unit");f.trace.push("delete");return cleanup;};
        const result=createMacosVmLifecycleApplication(f.ports).create({backend:"macos-vm",sourceImage:"base"});
        expect(result).toEqual({kind:"clone-failed",evidence:{target:"ccc-owner-unit",command:primary,cleanup}});
        expect(f.read()).toBeUndefined();expect(f.trace).not.toContain("claim");
        expect(f.trace.slice(-2)).toEqual(["clone","delete"]);
    });

    it("gives a cloned machine the size asked for, and leaves the image's size alone otherwise",()=>{
        const f=nativeLeaves();
        const result=createMacosVmLifecycleApplication(f.ports).create({backend:"macos-vm",sourceImage:"base",cpus:8});
        expect(result).toMatchObject({kind:"completed"});
        expect(f.trace.indexOf('resize ccc-owner-unit {"cpus":8}')).toBe(f.trace.indexOf("clone base ccc-owner-unit")+1);
        expect(f.read()).toMatchObject({cpus:8});expect(f.read()?.memoryMb).toBeUndefined();
        const plain=nativeLeaves();
        createMacosVmLifecycleApplication(plain.ports).create({backend:"macos-vm",sourceImage:"base"});
        expect(plain.trace.some(step=>step.startsWith("resize"))).toBe(false);
    });

    it("removes a clone that could not be given its size",()=>{
        const f=nativeLeaves();
        const refused=f.observe({status:1,stdout:"",stderr:"too little memory"});
        f.ports.resizeInstance=()=>refused;
        const result=createMacosVmLifecycleApplication(f.ports).create({backend:"macos-vm",sourceImage:"base",memoryMb:1024});
        expect(result).toMatchObject({kind:"clone-failed",evidence:{command:refused}});
        expect(f.trace.at(-1)).toBe("delete ccc-owner-unit");expect(f.read()).toBeUndefined();
    });

    it("preserves running runtime identity when native provider stop fails",async()=>{
        const runtime={runtimeId:"exact-runtime",providerPid:71};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",runtime});
        const evidence={status:7,stdout:"",stderr:"native stop refused"};
        f.ports.stopInstance=()=>f.observe(evidence);
        const result=await createMacosVmLifecycleApplication(f.ports).stop({deviceId:"unit"});
        expect(result).toEqual({kind:"failed",evidence});
        expect(f.read()).toMatchObject({status:"running",runtime});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace).not.toContain("recording-signal");
    });
    it("metadata create is synchronous and claim raw exceptions preserve identity",()=>{
        const f=nativeLeaves();f.ports.claim=()=>{throw f.fault;};
        let error:unknown;try{createMacosVmLifecycleApplication(f.ports).create({backend:"macos-vm",name:"Unit"});}catch(value){error=value;}
        expect(error).toBe(f.fault);expect(f.trace).toEqual(["read"]);expect(f.read()).toBeUndefined();
    });
    it("image alias clones before claiming and a claim exception compensates before rethrow",()=>{
        const f=nativeLeaves();f.ports.claim=()=>{f.trace.push("claim-throw");throw f.fault;};
        let error:unknown;try{createMacosVmLifecycleApplication(f.ports).create({backend:"macos-vm",name:"Unit",sourceImage:"preferred",image:"ignored"});}catch(value){error=value;}
        expect(error).toBe(f.fault);expect(f.trace.filter(value=>value.startsWith("clone")||value.startsWith("delete")||value==="claim-throw")).toEqual(["clone preferred ccc-owner-unit","claim-throw","delete ccc-owner-unit"]);
    });
    it("preserves opaque child receiver, launch/readback and skipped readiness ordering",async()=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart"});
        const result=await createMacosVmLifecycleApplication(f.ports).start({deviceId:"unit",waitForBoot:false});
        expect(result?.kind).toBe("completed");expect(f.trace.indexOf("spawn")).toBeLessThan(f.trace.indexOf("wait-start"));
        expect(f.trace.indexOf("wait-start")).toBeLessThan(f.trace.indexOf("unref"));expect(f.trace).not.toContain("boot");
        expect(f.read()).toMatchObject({status:"running",runtime:{providerPid:71},bootReady:false});expect(f.read()).not.toHaveProperty("lifecycle");
    });
    it("a successor prevents runtime publication and guarded rollback from stopping its instance",async()=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart"});
        f.ports.waitProviderStart=async()=>{f.replace({id:"unit",status:"running",providerInstance:"ccc-owner-unit",lifecycle:{runtimeId:"successor",operation:"start",claimedAt:"now"}});return null;};
        const result=await createMacosVmLifecycleApplication(f.ports).start({deviceId:"unit",waitForBoot:false});
        expect(result?.kind).toBe("problem");expect(f.read()?.lifecycle?.runtimeId).toBe("successor");expect(f.trace).not.toContain("stop ccc-owner-unit");
    });
    it("stop clears runtime and recording only after the native stop result",async()=>{
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",runtime:{providerPid:71},recording:{runtimeId:"recorder",pid:17,processIdentity:{pid:17,startToken:"birth",commandHash:"a".repeat(64)},active:false}});
        const result=await createMacosVmLifecycleApplication(f.ports).stop({deviceId:"unit"});
        expect(result?.kind).toBe("completed");expect(f.trace.indexOf("stop ccc-owner-unit")).toBeLessThan(f.trace.indexOf("recording-signal"));
        expect(f.read()).toMatchObject({status:"stopped",runtime:null,recording:null,bootReady:false});
    });
    it("refused recorder signaling retains identity and recovery metadata after provider stop",async()=>{
        const recording={runtimeId:"recorder",pid:17,processIdentity:{pid:17,startToken:"birth",commandHash:"command"},active:true,remotePath:"/video"};
        const recovery={candidateProviderInstance:"recovery"};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",runtime:{providerPid:71},recording,restoreRecovery:recovery});
        f.ports.signalRecording=()=>({signaled:false,reason:"runtime-process-identity-mismatch"});
        f.ports.interruptGuestRecording=()=>{throw Error("remote cleanup must not run after identity refusal");};
        const result=await createMacosVmLifecycleApplication(f.ports).stop({deviceId:"unit"});
        expect(result?.kind).toBe("problem");expect((result?.kind === "problem" ? result.value : undefined)).toMatchObject({error:"macos-recording-cleanup-incomplete",reason:"runtime-process-identity-mismatch"});
        expect(f.read()).toMatchObject({status:"stopped",runtime:null,recording,restoreRecovery:recovery});
        expect(f.read()).not.toHaveProperty("lifecycle");expect(f.trace).not.toContain("recording-wait");
    });
    it("unconfirmed recorder exit reports partial stop without discarding its generation",async()=>{
        const recording={runtimeId:"recorder",pid:17,processIdentity:{pid:17,startToken:"birth",commandHash:"command"},active:true};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async(runtime,timeout)=>{expect(runtime).toMatchObject(recording);expect(timeout).toBe(1000);return false;};
        const result=await createMacosVmLifecycleApplication(f.ports).stop({deviceId:"unit"});
        expect(result?.kind).toBe("problem");expect(f.read()).toMatchObject({status:"stopped",recording});expect(f.read()).not.toHaveProperty("lifecycle");
    });
    it("confirmed recorder exit allows stop to clear recording metadata",async()=>{
        const recording={runtimeId:"recorder",pid:17,processIdentity:{pid:17,startToken:"birth",commandHash:"command"},active:true};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async(runtime)=>{expect(runtime).toMatchObject(recording);return true;};
        const result=await createMacosVmLifecycleApplication(f.ports).stop({deviceId:"unit"});
        expect(result?.kind).toBe("completed");expect(f.read()).toMatchObject({status:"stopped",recording:null});
    });
    it.each(["refused","unconfirmed"])("forced delete stops before resource deletion when recording cleanup is %s",async mode=>{
        const recording={runtimeId:"recorder",pid:17,processIdentity:{pid:17,startToken:"birth",commandHash:"command"}};
        const snapshots=[{id:"snapshot",provider:"tart",providerInstance:"snap"}],restoreRecovery={candidateProviderInstance:"recovery"};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",providerResourceManaged:true,recording,snapshots,restoreRecovery});
        f.ports.signalRecording=()=>({signaled:mode==="unconfirmed",reason:"runtime-process-identity-unavailable"});
        f.ports.waitRecordingExit=async()=>false;
        const result=await createMacosVmLifecycleApplication(f.ports).delete({deviceId:"unit",force:true});
        expect(result?.kind).toBe("problem");expect(f.trace.filter(value=>value.startsWith("delete "))).toEqual([]);
        expect(f.read()).toMatchObject({status:"stopped",runtime:null,recording,snapshots,restoreRecovery});expect(f.read()).not.toHaveProperty("lifecycle");
    });
    it("already-stopped devices retain unverified recordings instead of deleting resources",async()=>{
        const recording={pid:17,active:false};
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",providerResourceManaged:true,recording});
        f.ports.signalRecording=()=>({signaled:false,reason:"runtime-process-identity-missing"});
        const result=await createMacosVmLifecycleApplication(f.ports).delete({deviceId:"unit"});
        expect(result?.kind).toBe("problem");expect(f.trace.filter(value=>value.startsWith("delete "))).toEqual([]);expect(f.read()?.recording).toEqual(recording);
    });
    it("forced delete removes managed resources only after confirmed recorder exit",async()=>{
        const recording={runtimeId:"recorder",pid:17,processIdentity:{pid:17,startToken:"birth",commandHash:"a".repeat(64)}};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",providerResourceManaged:true,recording});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async(runtime)=>{expect(runtime).toMatchObject(recording);f.trace.push("recording-exited");return true;};
        const result=await createMacosVmLifecycleApplication(f.ports).delete({deviceId:"unit",force:true});
        expect(result?.kind).toBe("completed");expect(f.read()).toBeUndefined();
        expect(f.trace.indexOf("delete ccc-owner-unit")).toBeGreaterThan(f.trace.indexOf("recording-exited"));
    });
    it("a recording successor survives completed cleanup and blocks forced resource deletion",async()=>{
        const recording={runtimeId:"recorder",pid:17,processIdentity:{pid:17,startToken:"birth",commandHash:"command"}};
        const successor={runtimeId:"successor",pid:18,processIdentity:{pid:18,startToken:"new-birth",commandHash:"new-command"}};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",providerResourceManaged:true,recording});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async()=>{f.replace({...f.read()!,recording:successor});return true;};
        const result=await createMacosVmLifecycleApplication(f.ports).delete({deviceId:"unit",force:true});
        expect(result?.kind).toBe("problem");expect(f.read()?.recording).toEqual(successor);expect(f.trace.filter(value=>value.startsWith("delete "))).toEqual([]);
    });
    it("cleanup refusal cannot restore state over a different lifecycle owner",async()=>{
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording:{runtimeId:"recorder",pid:17}});
        const successor={id:"unit",status:"running",lifecycle:{runtimeId:"successor",operation:"start",claimedAt:"now"}};
        f.ports.signalRecording=()=>{f.replace(successor);return {signaled:false,reason:"runtime-process-identity-missing"};};
        const result=await createMacosVmLifecycleApplication(f.ports).stop({deviceId:"unit"});
        expect(result?.kind).toBe("problem");expect(result).toMatchObject({kind:"problem",value:{error:"owner-device-state-conflict"}});expect(f.read()).toEqual(successor);
    });
    it.each(["boot-failure","helper-failure"])("publishes truthful started partial fields on %s",async mode=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",ssh:{user:"user",host:null}});
        f.ports.waitBoot=async(_plan,timeout,budget)=>{expect(timeout).toBe(900000);expect(budget.remainingMs()).toBe(900000);return mode==="boot-failure"?{ready:false,error:"raw-ip-failure"}:{ready:true,ip:"192.0.2.4"};};
        f.ports.waitGuestHelper=async()=>mode==="helper-failure"?{ok:false,error:"raw-helper-failure",provisioning:{status:"failed"}}:{ok:true};
        const result=await createMacosVmLifecycleApplication(f.ports).start({deviceId:"unit",waitForBoot:true,bootTimeoutMs:900000});
        expect(result?.kind).toBe("problem");expect(f.read()?.status).toBe(mode==="boot-failure"?"starting":"running");expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.read()?.runtime?.providerPid).toBe(71);if(mode==="helper-failure")expect(f.read()?.ssh?.host).toBe("192.0.2.4");
    });
    it("managed deletion records already-completed snapshot progress when a later delete fails",async()=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerResourceManaged:true,providerInstance:"ccc-owner-unit",snapshots:[{id:"snapshot",provider:"tart",providerInstance:"snap"}]});
        f.ports.deleteInstance=(_plan,instance)=>{f.trace.push(`delete ${instance}`);return f.observe({status:instance==="ccc-owner-unit"?9:0,stdout:"raw out",stderr:"raw err"});};
        const result=await createMacosVmLifecycleApplication(f.ports).delete({deviceId:"unit"});
        expect(result?.kind).toBe("failed");expect(f.trace.filter(value=>value.startsWith("delete"))).toEqual(["delete snap","delete ccc-owner-unit"]);
        expect(f.read()?.snapshots).toEqual([]);expect(f.read()?.status).toBe("stopped");
    });
});

describe("macOS image and snapshot publication",()=>{
    it("issues fresh identities for same-name clones without changing the historical source",async()=>{
        const source:MacosVmDevice={id:"legacy-source",name:"Historical",status:"stopped",provider:"tart",providerInstance:"legacy-native"};
        const f=nativeLeaves(source),records=new Map<string,MacosVmDevice>([[source.id,source]]);
        let sequence=0;
        const ports=imagePorts(f);
        ports.deviceId=()=>`macos-clone-${++sequence}`;
        ports.read=()=>[...records.values()];
        ports.find=id=>records.get(id||"")||null;
        ports.claim=device=>{records.set(device.id,device);return {ok:true};};
        ports.transition=(id,expected,replacement)=>{const current=records.get(id||"");if(current!==expected)return {matched:false,found:Boolean(current),device:current};if(replacement)records.set(id!,replacement);else records.delete(id!);return {matched:true,found:true,device:replacement};};
        ports.providerPlan=device=>({...f.nativePlan,providerInstance:device.providerInstance||`ccc-owner-${device.id}`});
        const lifecycle=createMacosVmLifecycleApplication({...f.ports,read:ports.read,find:id=>ports.find(id)||null,claim:ports.claim,transition:ports.transition});
        const app=createMacosImageSnapshots(ports,lifecycle);
        expect((await app.clone({name:"Same 名称",sourceDeviceId:source.id}))?.kind).toBe("completed");
        expect((await app.clone({name:"Same 名称",sourceDeviceId:source.id}))?.kind).toBe("completed");
        expect([...records.keys()]).toEqual(["legacy-source","macos-clone-1","macos-clone-2"]);
        expect(records.get("legacy-source")).toMatchObject({id:"legacy-source",providerInstance:"legacy-native",status:"stopped"});
        expect(records.get("macos-clone-1")?.providerInstance).not.toBe(records.get("macos-clone-2")?.providerInstance);
        expect(sequence).toBe(2);
    });
    it("refuses caller clone identity before source recovery or native mutation",async()=>{
        const source:MacosVmDevice={id:"legacy-source",status:"starting",provider:"tart",providerInstance:"legacy-native",lifecycle:{runtimeId:"old",operation:"start",claimedAt:"2020-01-01T00:00:00.000Z"}};
        const f=nativeLeaves(source),ports=imagePorts(f);
        ports.deviceId=()=>{throw Error("caller IDs must be rejected before admission");};
        const result=await createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports)).clone({name:"Chosen",deviceId:"old-id",sourceDeviceId:source.id,force:true});
        expect(result?.kind).toBe("refused");
        expect(f.trace).toEqual([]);
        expect(f.read()).toBe(source);
    });

    it("releases the source before destination publication and compensates a publication exception",async()=>{
        const source:MacosVmDevice={id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit"};
        const f=nativeLeaves(source);
        const resources=new Set(["ccc-owner-unit"]);
        f.ports.cloneInstance=(_plan,_source,target)=>{resources.add(target);return f.observe({status:0,stdout:"",stderr:""});};
        f.ports.deleteInstance=(_plan,instance)=>{resources.delete(instance);return f.observe({status:0,stdout:"",stderr:""});};
        f.ports.claim=destination=>{
            expect(destination).toMatchObject({id:"copy",providerInstance:"ccc-owner-copy",providerResourceManaged:true,
                clonedFrom:{deviceId:"unit",providerInstance:"ccc-owner-unit"}});
            expect(f.read()).toMatchObject({id:"unit",status:"stopped",providerInstance:"ccc-owner-unit"});
            expect(f.read()).not.toHaveProperty("lifecycle");
            throw f.fault;
        };
        const ports=imagePorts(f);
        ports.deviceId=()=>"copy";
        ports.providerPlan=device=>({...f.nativePlan,providerInstance:device.providerInstance||`ccc-owner-${device.id}`});
        const app=createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports));
        await expect(app.clone({name:"Copy",sourceDeviceId:"unit"})).rejects.toBe(f.fault);
        expect(resources).toEqual(new Set(["ccc-owner-unit"]));
        expect(f.read()).not.toHaveProperty("lifecycle");
    });

    it("returns the established refusal when a publication exception cannot clean its new clone",async()=>{
        const f=nativeLeaves();
        f.ports.claim=()=>{throw f.fault;};
        const cleanup:MacosVmNativeObservation={ok:false,timedOut:false,detail:"must not become publication text",evidence:{status:0,stdout:"success-looking receipt",stderr:""}};
        f.ports.deleteInstance=(_plan,instance)=>{expect(instance).toBe("ccc-owner-unit");f.trace.push("failed-cleanup");return cleanup;};
        const ports=imagePorts(f);
        ports.imageDiagnostic=(observation,kind)=>{expect(observation).toBe(cleanup);expect(kind).toBe("output");return "owned cleanup denied";};
        const result=await createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports)).clone({sourceImage:"base"});
        expect(result).toEqual({kind:"refused",message:"Owner device state update failed; macOS VM rollback failed: owned cleanup denied"});
        expect(f.read()).toBeUndefined();
        expect(f.trace.filter(value=>value==="failed-cleanup")).toHaveLength(1);
    });

    it("releases the source on a failed clone fact even when the opaque receipt looks successful",async()=>{
        const f=nativeLeaves({id:"source",status:"stopped",provider:"tart",providerInstance:"owned-source"});
        const failed:MacosVmNativeObservation={ok:false,timedOut:false,detail:"clone refused",evidence:{status:0,stdout:"cloned",stderr:""}};
        f.ports.cloneInstance=()=>failed;
        f.ports.deleteInstance=()=>{throw Error("an ordinary failure has no timeout cleanup");};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).clone({sourceDeviceId:"source"});
        expect(result).toEqual({kind:"clone-failed",evidence:{target:"ccc-owner-unit",command:failed,cleanup:null}});
        expect(f.read()).toMatchObject({id:"source",status:"stopped",providerInstance:"owned-source"});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace).not.toContain("claim");
    });

    it.each(["clone","createSnapshot","restoreSnapshot"] as const)("refuses image %s after an unconfirmed recorder exit and retains the completed provider stop",async operation=>{
        const recording={runtimeId:"recording",pid:17,active:true,remotePath:"/video"};
        const restoreRecovery={candidateProviderInstance:"retained-recovery"};
        const f=nativeLeaves({id:"source",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording,
            runtime:{providerPid:71},bootReady:true,restoreRecovery,
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        f.ports.stopInstance=()=>{f.trace.push("stop");return {ok:true,timedOut:false,detail:"",evidence:{status:9,stdout:"opaque stop evidence",stderr:""}};};
        f.ports.signalRecording=()=>{f.trace.push("signal");return {signaled:true};};
        f.ports.waitRecordingExit=async(value,timeout)=>{expect(value).toBe(recording);expect(timeout).toBe(1000);f.trace.push("wait");return false;};
        const ports=imagePorts(f);
        ports.deviceId=()=>"copy";
        ports.providerPlan=device=>({...f.nativePlan,providerInstance:device.providerInstance||"ccc-owner-copy"});
        ports.snapshotId=name=>name==="After"?"snapshot-after":"snapshot-before";
        const app=createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports));
        const result=operation==="clone"
            ? await app.clone({sourceDeviceId:"source",force:true})
            : await app[operation]({deviceId:"source",snapshotName:operation==="createSnapshot"?"After":"Before",force:true});
        expect(result).toMatchObject({kind:"problem",value:{error:"macos-recording-cleanup-incomplete",reason:"runtime-process-exit-unconfirmed"}});
        expect(f.trace.indexOf("stop")).toBeLessThan(f.trace.indexOf("signal"));
        expect(f.trace.indexOf("signal")).toBeLessThan(f.trace.indexOf("guest-recording-interrupt"));
        expect(f.trace.indexOf("guest-recording-interrupt")).toBeLessThan(f.trace.indexOf("wait"));
        expect(f.trace.filter(value=>value.startsWith("clone ")||value.startsWith("delete "))).toEqual([]);
        expect(f.read()).toMatchObject({status:"stopped",runtime:null,bootReady:false,recording,restoreRecovery});
        expect(f.read()).not.toHaveProperty("lifecycle");
    });

    it("refuses an already-stopped snapshot with recorder metadata without fabricating provider-stop fields",async()=>{
        const recording={runtimeId:"recorder",pid:17,active:false},runtime={providerPid:71};
        const restoreRecovery={candidateProviderInstance:"retained-recovery"};
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",recording,runtime,bootReady:true,restoreRecovery});
        f.ports.signalRecording=()=>({signaled:false,reason:"runtime-process-identity-unavailable"});
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).createSnapshot({deviceId:"unit",snapshotName:"After"});
        expect(result).toMatchObject({kind:"problem",value:{error:"macos-recording-cleanup-incomplete",reason:"runtime-process-identity-unavailable"}});
        expect(f.read()).toMatchObject({status:"stopped",runtime,bootReady:true,recording,restoreRecovery});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace.filter(value=>/^(stop |clone |delete )/.test(value)||value==="recording-wait"||value==="guest-recording-interrupt")).toEqual([]);
    });

    it("accepts a proven already-exited recorder only after captured-generation exit confirmation",async()=>{
        const recording={runtimeId:"recorder",pid:17,active:true};
        const f=nativeLeaves({id:"source",status:"stopped",provider:"tart",providerInstance:"owned-source",recording});
        f.ports.signalRecording=(value,signal)=>{expect(value).toBe(recording);expect(signal).toBe("SIGINT");f.trace.push("already-exited");return {signaled:false,exited:true};};
        f.ports.waitRecordingExit=async(value,timeout)=>{expect(value).toBe(recording);expect(timeout).toBe(1000);f.trace.push("confirmed-exit");return true;};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).clone({sourceDeviceId:"source"});
        expect(result?.kind).toBe("completed");
        expect(f.trace.indexOf("confirmed-exit")).toBeGreaterThan(f.trace.indexOf("already-exited"));
        expect(f.trace.indexOf("clone owned-source ccc-owner-unit")).toBeGreaterThan(f.trace.indexOf("confirmed-exit"));
        expect(f.trace).not.toContain("guest-recording-interrupt");
        expect(f.trace.filter(value=>value.startsWith("stop "))).toEqual([]);
    });

    it("retains recorder and recovery evidence after forced clone signaling is refused",async()=>{
        const recording={runtimeId:"recorder",pid:17,active:true};
        const restoreRecovery={candidateProviderInstance:"retained-recovery"};
        const f=nativeLeaves({id:"source",status:"running",provider:"tart",providerInstance:"owned-source",recording,restoreRecovery});
        f.ports.signalRecording=()=>({signaled:false,reason:"runtime-process-identity-mismatch"});
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).clone({sourceDeviceId:"source",force:true});
        expect(result).toMatchObject({kind:"problem",value:{error:"macos-recording-cleanup-incomplete",reason:"runtime-process-identity-mismatch"}});
        expect(f.read()).toMatchObject({status:"stopped",runtime:null,recording,restoreRecovery});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace).not.toContain("recording-wait");expect(f.trace).not.toContain("guest-recording-interrupt");
        expect(f.trace.filter(value=>/^(clone |delete )/.test(value))).toEqual([]);
    });

    it("does not settle the recorder or publish stopped state when forced restore provider stop fails",async()=>{
        const recording={runtimeId:"recorder",pid:17},runtime={providerPid:71};
        const restoreRecovery={candidateProviderInstance:"retained-recovery"};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording,runtime,bootReady:true,restoreRecovery,
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        const stop=f.observe({status:7,stdout:"",stderr:"stop denied"});f.ports.stopInstance=()=>stop;
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before",force:true});
        expect(result).toEqual({kind:"failed",evidence:stop.evidence});
        expect(f.read()).toMatchObject({status:"running",runtime,bootReady:true,recording,restoreRecovery});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace.filter(value=>/^(clone |delete |recording-)/.test(value))).toEqual([]);
    });

    it("rethrows a provider-stop observation without inventing a stopped partial state",async()=>{
        const recording={runtimeId:"recorder",pid:17},runtime={providerPid:71};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording,runtime,bootReady:true});
        f.ports.stopInstance=()=>{throw f.fault;};
        await expect(createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).createSnapshot({deviceId:"unit",snapshotName:"After",force:true})).rejects.toBe(f.fault);
        expect(f.read()).toMatchObject({status:"running",runtime,bootReady:true,recording});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace.filter(value=>/^(clone |delete |recording-)/.test(value))).toEqual([]);
    });

    it("rethrows the exact recorder observation and preserves the completed stop and prepared restore",async()=>{
        const recording={runtimeId:"recorder",pid:17,active:true};
        const restoreRecovery={snapshotId:"snapshot-before",snapshotName:"Before",candidateProviderInstance:"owned-candidate",phase:"prepared"};
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording,restoreRecovery,
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async()=>{throw f.fault;};
        await expect(createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before",force:true})).rejects.toBe(f.fault);
        expect(f.read()).toMatchObject({status:"stopped",runtime:null,recording,restoreRecovery});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace.filter(value=>/^(clone |delete )/.test(value))).toEqual([]);
    });

    it("preserves an exact successor recorder written during the exit wait before snapshot cloning",async()=>{
        const recording={runtimeId:"recorder",pid:17};
        const successor={runtimeId:"successor",pid:18,processIdentity:{pid:18,startToken:"new-birth",commandHash:"b".repeat(64)}};
        const restoreRecovery={candidateProviderInstance:"retained-recovery"};
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",recording,restoreRecovery});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async()=>{f.replace({...f.read()!,recording:successor});return true;};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).createSnapshot({deviceId:"unit",snapshotName:"After"});
        expect(result).toMatchObject({kind:"problem"});
        expect(f.read()?.recording).toBe(successor);expect(f.read()?.restoreRecovery).toBe(restoreRecovery);
        expect(f.trace.filter(value=>/^(clone |delete )/.test(value))).toEqual([]);
    });

    it("preserves a lifecycle successor during the recorder wait before resumed restore effects",async()=>{
        const recording={runtimeId:"recorder",pid:17};
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",recording,
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}],
            restoreRecovery:{snapshotId:"snapshot-before",snapshotName:"Before",candidateProviderInstance:"owned-candidate",phase:"prepared"}});
        let successor:MacosVmDevice|undefined;
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async()=>{successor={...f.read()!,lifecycle:{runtimeId:"successor",operation:"start",claimedAt:"now"}};f.replace(successor);return true;};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result).toMatchObject({kind:"problem",value:{error:"owner-device-state-conflict"}});
        expect(f.read()).toBe(successor);
        expect(f.trace.filter(value=>/^(clone |delete )/.test(value))).toEqual([]);
    });

    it("reports a guarded abort conflict when recorder refusal loses its lifecycle owner",async()=>{
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording:{runtimeId:"recorder",pid:17}});
        const successor:MacosVmDevice={id:"unit",status:"running",recording:{runtimeId:"successor-recorder",pid:18},lifecycle:{runtimeId:"successor",operation:"start",claimedAt:"now"}};
        f.ports.signalRecording=()=>{f.replace(successor);return {signaled:false,reason:"runtime-process-identity-mismatch"};};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).createSnapshot({deviceId:"unit",snapshotName:"After",force:true});
        expect(result).toMatchObject({kind:"problem",value:{error:"owner-device-state-conflict"}});
        expect(f.read()).toBe(successor);
        expect(f.trace.filter(value=>/^(clone |delete )/.test(value))).toEqual([]);
    });

    it("retains a successor and reports conflict when an exceptional recorder wait cannot publish its abort",async()=>{
        const f=nativeLeaves({id:"unit",status:"running",provider:"tart",providerInstance:"ccc-owner-unit",recording:{runtimeId:"recorder",pid:17}});
        const successor:MacosVmDevice={id:"unit",status:"running",recording:{runtimeId:"successor-recorder",pid:18},
            restoreRecovery:{candidateProviderInstance:"successor-recovery"},lifecycle:{runtimeId:"successor",operation:"start",claimedAt:"now"}};
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async()=>{f.replace(successor);throw f.fault;};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).createSnapshot({deviceId:"unit",snapshotName:"After",force:true});
        expect(result).toMatchObject({kind:"problem",value:{error:"owner-device-state-conflict"}});
        expect(f.read()).toBe(successor);
        expect(f.trace.filter(value=>/^(clone |delete )/.test(value))).toEqual([]);
    });

    it.each(["prepared","activated"])("refuses resumed %s restore cleanup until recorder exit is confirmed",async phase=>{
        const recording={runtimeId:"recorder",pid:17};
        const restoreRecovery={snapshotId:"snapshot-before",snapshotName:"Before",candidateProviderInstance:"owned-candidate",phase};
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",recording,restoreRecovery,
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async()=>false;
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result).toMatchObject({kind:"problem",value:{error:"macos-recording-cleanup-incomplete",reason:"runtime-process-exit-unconfirmed"}});
        expect(f.read()).toMatchObject({status:"stopped",recording,restoreRecovery});
        expect(f.read()).not.toHaveProperty("lifecycle");
        expect(f.trace.filter(value=>/^(stop |clone |delete )/.test(value))).toEqual([]);
    });

    it("keeps a successor snapshot reference when publication loses its lifecycle claim",async()=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit"});
        const successor:MacosVmDevice={id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",
            lifecycle:{runtimeId:"successor",operation:"snapshot-create",claimedAt:"now"},
            snapshots:[{id:"successor-snapshot",provider:"tart",providerInstance:"ccc-owner-unit-snapshot-before"}]};
        f.ports.cloneInstance=()=>{f.replace(successor);return f.observe({status:0,stdout:"",stderr:""});};
        f.ports.deleteInstance=()=>{throw Error("successor-owned snapshot must not be deleted");};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).createSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result).toMatchObject({kind:"problem",value:{error:"owner-device-state-conflict",operation:"snapshot-create",
            rollback:{ok:false,attempted:false,reason:"provider-instance-owned-by-successor",providerInstance:"ccc-owner-unit-snapshot-before"}}});
        expect(f.read()).toBe(successor);
    });

    it.each([
        {label:"was put in place already",phase:"activated",state:"stopped" as const},
        {label:"is gone",phase:"prepared",state:"absent" as const},
    ])("copies the snapshot again before the machine is deleted when the recorded candidate $label",async({phase,state})=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}],
            restoreRecovery:{snapshotId:"snapshot-before",snapshotName:"Before",candidateProviderInstance:"old-candidate",phase}});
        const ports={...imagePorts(f),instanceState:()=>state};
        const result=await createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        const fresh="ccc-owner-unit-restore-snapshot-before-claim";
        expect(result?.kind).toBe("completed");
        expect(f.trace.filter(value=>/^(clone|delete) /.test(value))).toEqual([
            `clone owned-snapshot ${fresh}`,"delete ccc-owner-unit",`clone ${fresh} ccc-owner-unit`,`delete ${fresh}`,"delete old-candidate",
        ]);
        expect(f.read()).toMatchObject({restoreRecovery:null,restoredFrom:{id:"snapshot-before"}});
    });

    it("resumes a matching prepared candidate without replaying its preparation",async()=>{
        const phase="prepared";
        const candidate="owned-candidate",superseded="older-candidate";
        const recording={runtimeId:"recorder",pid:17};
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",recording,
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}],
            restoreRecovery:{snapshotId:"snapshot-before",snapshotName:"Before",candidateProviderInstance:candidate,phase,supersededCandidateProviderInstances:[superseded]}});
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async(value)=>{expect(value).toBe(recording);f.trace.push("confirmed-exit");return true;};
        f.ports.cloneInstance=(_plan,source,target)=>{expect(source).toBe(candidate);expect(target).toBe("ccc-owner-unit");f.trace.push("activate");return f.observe({status:0,stdout:"activated",stderr:""});};
        f.ports.deleteInstance=(_plan,instance)=>{f.trace.push(`delete ${instance}`);return f.observe({status:0,stdout:"",stderr:""});};
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result?.kind).toBe("completed");
        expect(f.trace.indexOf("confirmed-exit")).toBeGreaterThan(-1);
        expect(f.trace.findIndex(value=>value==="activate"||value.startsWith("delete "))).toBeGreaterThan(f.trace.indexOf("confirmed-exit"));
        expect(f.trace.filter(value=>value==="activate")).toHaveLength(1);
        expect(f.trace.filter(value=>value.startsWith("delete "))).toEqual(["delete ccc-owner-unit",`delete ${candidate}`,`delete ${superseded}`]);
        expect(f.read()).toMatchObject({status:"stopped",recording:null,restoreRecovery:null,restoredFrom:{id:"snapshot-before",name:"Before"}});
        expect(f.read()).not.toHaveProperty("lifecycle");
    });

    it("registers the restore candidate before primary deletion and preserves it after both native failures",async()=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        const primary:MacosVmNativeObservation={ok:false,timedOut:false,detail:"native-only primary Error.message",evidence:{status:0,stdout:"",stderr:"",error:{message:"do not persist primary error"}}};
        const activation:MacosVmNativeObservation={ok:false,timedOut:false,detail:"native-only activation Error.message",evidence:{status:0,stdout:"",stderr:"",error:{message:"do not persist activation error"}}};
        let candidate:string|undefined;
        f.ports.cloneInstance=(_plan,source,target)=>{
            if(source==="owned-snapshot"){candidate=target;f.trace.push("prepare");return {ok:true,timedOut:false,detail:"",evidence:{status:9,stdout:"opaque preparation receipt",stderr:""}};}
            expect(source).toBe(candidate);expect(target).toBe("ccc-owner-unit");f.trace.push("activate");return activation;
        };
        f.ports.deleteInstance=(_plan,instance)=>{
            expect(instance).toBe("ccc-owner-unit");
            expect(f.read()).toMatchObject({lifecycle:{operation:"snapshot-restore"},restoreRecovery:{phase:"prepared",candidateProviderInstance:candidate}});
            f.trace.push("delete-primary");return primary;
        };
        const ports=imagePorts(f),diagnostics:MacosVmNativeObservation[]=[];
        ports.imageDiagnostic=(observation,kind)=>{expect(kind).toBe("operation");diagnostics.push(observation);return "exit 0";};
        const result=await createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result).toEqual({kind:"restore-failed",candidate,error:"primary delete: exit 0; activation: exit 0",cloneEvidence:null});
        expect(diagnostics).toEqual([primary,activation]);
        expect(f.trace.filter(value=>["prepare","delete-primary","activate"].includes(value))).toEqual(["prepare","delete-primary","activate"]);
        expect(f.read()).toMatchObject({status:"stopped",restoreRecovery:{phase:"prepared",candidateProviderInstance:candidate,error:"primary delete: exit 0; activation: exit 0"}});
        expect(f.read()).not.toHaveProperty("lifecycle");
    });

    it("preserves a same-claim successor recorder when resumed prepared restore activation fails",async()=>{
        const candidate="owned-candidate",recording={runtimeId:"captured-recorder",pid:17};
        const restoreRecovery={snapshotId:"snapshot-before",snapshotName:"Before",candidateProviderInstance:candidate,phase:"prepared",error:"previous activation failure"};
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",recording,restoreRecovery,
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        const resources=new Set(["ccc-owner-unit","owned-snapshot",candidate]);
        const successorRecording={runtimeId:"successor-recorder",pid:18,processIdentity:{pid:18,startToken:"successor-birth",commandHash:"b".repeat(64)}};
        let successor:MacosVmDevice|undefined,expectedSuccessor:MacosVmDevice|undefined,claim:MacosVmDevice["lifecycle"],afterActivation=0;
        f.ports.signalRecording=()=>({signaled:true});
        f.ports.waitRecordingExit=async value=>{expect(value).toBe(recording);f.trace.push("confirmed-exit");return true;};
        f.ports.deleteInstance=(_plan,instance)=>{
            expect(instance).toBe("ccc-owner-unit");expect(f.trace).toContain("confirmed-exit");
            resources.delete(instance);f.trace.push("delete-primary");return f.observe({status:0,stdout:"",stderr:""});
        };
        f.ports.cloneInstance=(_plan,source,target)=>{
            expect(source).toBe(candidate);expect(target).toBe("ccc-owner-unit");
            const current=f.read()!;claim=current.lifecycle;
            expect(claim).toMatchObject({operation:"snapshot-restore"});expect(current.restoreRecovery).toBe(restoreRecovery);
            successor={...current,recording:successorRecording};
            expectedSuccessor={...successor,lifecycle:{...claim!},recording:{...successorRecording},restoreRecovery:{...restoreRecovery}};
            f.replace(successor);f.trace.push("activation");afterActivation=f.trace.length;
            return f.observe({status:7,stdout:"",stderr:"activation denied"});
        };
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result).toMatchObject({kind:"problem",value:{error:"owner-device-state-conflict",operation:"snapshot-restore-recovery",
            rollback:{ok:false,attempted:false,reason:"restore-candidate-preserved",candidateProviderInstance:candidate}}});
        expect(f.read()).toBe(successor);expect(f.read()).toEqual(expectedSuccessor);
        expect(f.read()?.lifecycle).toBe(claim);expect(f.read()?.recording).toBe(successorRecording);expect(f.read()?.restoreRecovery).toBe(restoreRecovery);
        expect(resources).toEqual(new Set(["owned-snapshot",candidate]));
        expect(f.trace.filter(value=>value==="delete-primary"||value==="activation")).toEqual(["delete-primary","activation"]);
        expect(f.trace.slice(afterActivation).filter(value=>value==="transition"||value==="delete-primary"||value==="activation")).toEqual([]);
    });

    it("retains activation timeout cleanup evidence while keeping the prepared recovery candidate",async()=>{
        const candidate="owned-candidate";
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}],
            restoreRecovery:{snapshotId:"snapshot-before",snapshotName:"Before",candidateProviderInstance:candidate,phase:"prepared"}});
        const activation:MacosVmNativeObservation={ok:false,timedOut:true,detail:"activation timeout",evidence:{status:0,stdout:"success-looking native receipt",stderr:""}};
        const cleanup:MacosVmNativeObservation={ok:false,timedOut:false,detail:"activation target cleanup denied",evidence:{status:0,stdout:"another success-looking receipt",stderr:""}};
        f.ports.cloneInstance=(_plan,source,target)=>{expect(source).toBe(candidate);expect(target).toBe("ccc-owner-unit");f.trace.push("activation");return activation;};
        let deleted=0;
        f.ports.deleteInstance=(_plan,instance)=>{expect(instance).toBe("ccc-owner-unit");f.trace.push("delete-primary");return ++deleted===1?f.observe({status:0,stdout:"",stderr:""}):cleanup;};
        const ports=imagePorts(f);
        ports.imageDiagnostic=(observation,kind)=>{expect(observation).toBe(activation);expect(kind).toBe("operation");return "activation timed out";};
        const result=await createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result).toEqual({kind:"restore-failed",candidate,error:"activation timed out",cloneEvidence:{target:"ccc-owner-unit",command:activation,cleanup}});
        expect(f.trace.filter(value=>value==="delete-primary"||value==="activation")).toEqual(["delete-primary","activation","delete-primary"]);
        expect(f.read()).toMatchObject({status:"stopped",restoreRecovery:{candidateProviderInstance:candidate,phase:"prepared",error:"activation timed out"}});
        expect(f.read()).not.toHaveProperty("lifecycle");
    });

    it("preserves a successor written during primary deletion and never activates or cleans its candidate",async()=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        let successor:MacosVmDevice|undefined,candidate:string|undefined;
        f.ports.cloneInstance=(_plan,source,target)=>{expect(source).toBe("owned-snapshot");candidate=target;f.trace.push("prepare");return f.observe({status:0,stdout:"",stderr:""});};
        f.ports.deleteInstance=(_plan,instance)=>{
            expect(instance).toBe("ccc-owner-unit");
            successor={...f.read()!,lifecycle:{runtimeId:"successor",operation:"start",claimedAt:"now"}};
            f.replace(successor);f.trace.push("delete-primary");return f.observe({status:0,stdout:"",stderr:""});
        };
        const result=await createMacosImageSnapshots(imagePorts(f),createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result).toMatchObject({kind:"problem",value:{error:"owner-device-state-conflict",operation:"snapshot-restore-primary",
            rollback:{ok:false,attempted:false,reason:"restore-candidate-preserved",candidateProviderInstance:candidate}}});
        expect(f.read()).toBe(successor);
        expect(f.trace.filter(value=>value==="prepare"||value==="delete-primary")).toEqual(["prepare","delete-primary"]);
    });

    it("retains a failed candidate cleanup as retry metadata after successful activation",async()=>{
        const f=nativeLeaves({id:"unit",status:"stopped",provider:"tart",providerInstance:"ccc-owner-unit",
            snapshots:[{id:"snapshot-before",name:"Before",provider:"tart",providerInstance:"owned-snapshot"}]});
        const resources=new Set(["ccc-owner-unit","owned-snapshot"]);
        f.ports.cloneInstance=(_plan,_source,target)=>{resources.add(target);return f.observe({status:0,stdout:"restored",stderr:""});};
        const cleanup:MacosVmNativeObservation={ok:false,timedOut:false,detail:"Error.message is not the persisted fallback",evidence:{status:null,stdout:"",stderr:"",error:{message:"do not persist cleanup error"}}};
        f.ports.deleteInstance=(_plan,instance)=>{
            if(instance.includes("-restore-"))return cleanup;
            resources.delete(instance);return f.observe({status:0,stdout:"",stderr:""});
        };
        const ports=imagePorts(f);
        ports.imageDiagnostic=(observation,kind)=>{expect(observation).toBe(cleanup);expect(kind).toBe("cleanup");return "cleanup exit null";};
        const result=await createMacosImageSnapshots(ports,createMacosVmLifecycleApplication(f.ports)).restoreSnapshot({deviceId:"unit",snapshotName:"Before"});
        expect(result?.kind).toBe("completed");
        expect(f.read()).toMatchObject({status:"stopped",restoredFrom:{id:"snapshot-before",name:"Before"},
            restoreRecovery:{snapshotId:"snapshot-before",snapshotName:"Before",error:"cleanup exit null"}});
        expect(f.read()).not.toHaveProperty("lifecycle");
        const candidate=f.read()?.restoreRecovery?.candidateProviderInstance;
        expect(candidate).toContain("-restore-");
        expect(resources).toEqual(new Set(["ccc-owner-unit","owned-snapshot",candidate]));
    });
});
