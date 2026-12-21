import { expect, it, vi } from "vitest";
import { createUpdate } from "../system/application/update.js";
import { decide, type Installation, type LiveSession, type Readiness } from "../system/domain/update.js";
import type { OwnerFacts, UpdatePorts } from "../system/ports/system.js";

const session: LiveSession = {id:"s",project:"p",projectName:"app",title:"Shell 1"};

const state = "readable" as const;
it.each<[string, Readiness | undefined, number, string | undefined, unknown, number?]>([
    ["data of a later version",{release:"1",owner:"reachable",state:"newer"},1,"2",{go:false,reason:"state-newer"}],
    ["data nobody can read",{release:"2",owner:"absent",state:"unreadable"},0,undefined,{go:false,reason:"state-unreadable"}],
    ["output of an ended session",{release:"2",owner:"reachable",state},0,"1",{go:true,replaceOwner:"no"},1],
    ["output that only another protocol can read",{release:"2",owner:"incompatible",state},0,"1",{go:true,replaceOwner:"must"},1],
    ["an installation that does not start",undefined,0,"1",{go:false,reason:"broken"}],
    ["an owner that does not answer",{release:"2",owner:"silent",state},0,undefined,{go:false,reason:"owner-silent"}],
    ["no owner",{release:"2",owner:"absent",state},0,undefined,{go:true,replaceOwner:"no"}],
    ["another protocol with a session",{release:"2",owner:"incompatible",state},1,"1",{go:false,reason:"sessions"}],
    ["another protocol without sessions",{release:"2",owner:"incompatible",state},0,"1",{go:true,replaceOwner:"must"}],
    ["a new version with a session",{release:"2",owner:"reachable",state},1,"1",{go:true,replaceOwner:"no"}],
    ["a new version without sessions",{release:"2",owner:"reachable",state},0,"1",{go:true,replaceOwner:"try"}],
    ["the same version",{release:"1",owner:"reachable",state},0,"1",{go:true,replaceOwner:"no"}],
])("decides for %s",(_name,ready,live,release,expected,ended = 0) => expect(decide(ready,{live,ended},release)).toEqual(expected));

function fixture(change: Partial<{ready: Readiness | undefined; live: LiveSession[]; owner: OwnerFacts | "absent" | "silent"; retired: boolean}> = {}) {
    const now = {ready:{release:"2",owner:"reachable",state} as Readiness | undefined,live:[session],owner:{release:"1",protocol:1} as OwnerFacts | "absent" | "silent",retired:true,...change};
    const files: {current?: Installation} = {current:{version:"1",stamp:"a"}};
    const ports = {installed:() => files.current,ready:vi.fn(async () => now.ready),owner:async () => now.owner,sessions:async () => ({live:now.live,ended:0}),retireOwner:vi.fn(async () => now.retired),
        replace:vi.fn(),held:(reason: string,sessions: LiveSession[]) => Object.assign(new Error(reason),{sessions}),found:vi.fn(),withdrawn:vi.fn()} satisfies UpdatePorts;
    return {now,files,ports,update:createUpdate(ports,{version:"1",stamp:"a"})};
}

it("reports an installation once, only after its files stopped changing",() => {
    const {files,ports,update} = fixture();
    update.look();
    files.current = undefined;
    update.look();
    files.current = {version:"2",stamp:"b"};
    update.look();
    files.current = {version:"2",stamp:"c"};
    update.look();
    expect(update.pending()).toBeUndefined();
    update.look();
    update.look();
    expect(update.pending()?.version).toBe("2");
    expect(ports.found).toHaveBeenCalledTimes(1);
    files.current = {version:"1",stamp:"a"};
    update.look();
    expect(update.pending()).toBeUndefined();
    update.look();
    expect(ports.withdrawn).toHaveBeenCalledTimes(1);
});

it("restarts once for simultaneous requests and leaves a used owner alone",async () => {
    const {ports,update} = fixture();
    await Promise.all([update.restart(),update.restart()]);
    expect(ports.replace).toHaveBeenCalledTimes(1);
    expect(ports.retireOwner).not.toHaveBeenCalled();
});

it("holds the server, names the sessions and can be asked again",async () => {
    const {now,ports,update} = fixture({ready:{release:"2",owner:"incompatible",state}});
    await expect(update.restart()).rejects.toMatchObject({message:"sessions",sessions:[session]});
    expect(ports.replace).not.toHaveBeenCalled();
    now.live = [];
    // A session started between the look and the request.
    now.retired = false;
    await expect(update.restart()).rejects.toThrow("sessions");
    expect(ports.replace).not.toHaveBeenCalled();
    now.retired = true;
    await update.restart();
    expect(ports.replace).toHaveBeenCalledTimes(1);
});

it("does not need the idle owner to go when the new version can use it",async () => {
    const {ports,update} = fixture({live:[],retired:false});
    await update.restart();
    expect(ports.retireOwner).toHaveBeenCalledTimes(1);
    expect(ports.replace).toHaveBeenCalledTimes(1);
});
