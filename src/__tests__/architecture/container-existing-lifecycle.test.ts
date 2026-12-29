import { describe, expect, it, vi } from "vitest";
import { createContainerExistingLifecycle } from "../../container/application/container-existing-lifecycle.js";
import type { ContainerFitness } from "../../container/domain/container-fitness.js";
import type { ContainerExistingLifecyclePorts, ContainerExistingLifecycleRequest } from "../../container/ports/container-existing-lifecycle.js";

const id = "a".repeat(64);
/** Fits; whether it runs is what the engine says at each look. */
const use: ContainerFitness = { kind: "use", running: true };
const anew: ContainerFitness = { kind: "anew", because: "access", reason: "it may do everything" };
const restart: ContainerFitness = { kind: "restart", reason: "another folder is there" };

/** A container that remembers what was done with it. Each look takes the next answer, the last one stays. */
function fixture(running: boolean | undefined, looks: ContainerFitness[] = [use], ports: Partial<ContainerExistingLifecyclePorts> = {}) {
    const state = { running, exists: running !== undefined, did: [] as string[] };
    const left = [...looks];
    const identity = () => state.exists ? { containerId: id, running: state.running === true } : null;
    const all: ContainerExistingLifecyclePorts = {
        listContainer: () => ({ known: true, containerId: state.exists ? id : null }),
        identity, managedIdentity: identity,
        assertSources: () => undefined,
        fitness: () => { state.did.push("look"); const next = left.length > 1 ? left.shift()! : left[0]; return next === use ? { ...use, running: state.running === true } : next; },
        synchronize: () => { state.did.push("synchronize"); },
        start: () => { state.did.push("start"); state.running = true; return undefined; },
        assertNewOneCanStart: () => { state.did.push("try"); },
        stop: () => { state.did.push("stop"); state.running = false; },
        remove: () => { state.did.push("remove"); state.exists = false; },
        report: event => { state.did.push(event.kind); },
        refuseRunning: reason => { throw new Error(`running: ${reason}`); },
        refuseStopped: reason => { throw new Error(`stopped: ${reason}`); },
        leave: (_id, reason) => { throw new Error(`left: ${reason}`); },
        finish: () => { state.did.push("finish"); },
        ...ports,
    };
    const yes = vi.fn(), onRecreate = vi.fn();
    const run = (request: Partial<ContainerExistingLifecycleRequest> = {}) => createContainerExistingLifecycle(all).run({
        containerName: "name", replacementGuard: change => { change(); return true; }, assertReplacementApproved: yes, onRecreate,
        ...(running ? { initiallyRunningContainerId: id } : {}), ...request,
    });
    return { state, run, yes, onRecreate };
}

describe("the container that a project has", () => {
    it("is made when there is none", () => {
        const f = fixture(undefined);
        expect(f.run()).toEqual({ kind: "continue-to-create" });
        expect(f.state.did).toEqual([]);
    });

    it("is not made as long as nobody knows whether there is one, or when the one that ran is gone", () => {
        expect(() => fixture(false, [use], { listContainer: () => ({ known: false, containerId: null }) }).run()).toThrow("was preserved");
        expect(() => fixture(undefined).run({ initiallyRunningContainerId: id })).toThrow("refusing to create a replacement");
        expect(() => fixture(false).run({ initiallyRunningContainerId: "b".repeat(64) })).toThrow("refusing to create a replacement");
    });

    it("is used as it is, and looked at once more after a start", () => {
        const running = fixture(true);
        expect(running.run()).toEqual({ kind: "joined", containerId: id });
        expect(running.state.did).toEqual(["look", "synchronize", "finish"]);
        const stopped = fixture(false);
        expect(stopped.run()).toEqual({ kind: "joined", containerId: id });
        expect(stopped.state.did).toEqual(["look", "start", "look", "synchronize", "finish"]);
    });

    it("is not taken for used when it ends again at once after its start", () => {
        const f = fixture(false, [use], { start: () => { f.state.did.push("start"); return undefined; } });
        expect(f.run()).toEqual({ kind: "continue-to-create" });
        expect(f.yes).toHaveBeenCalledExactlyOnceWith({ containerId: id, running: false, reason: "the engine cannot start it: it ended again at once" });
        expect(f.state.did.slice(0, 3)).toEqual(["look", "start", "look"]);
    });

    it("is left alone when too little is known, before and after its start", () => {
        const leave: ContainerFitness = { kind: "leave", reason: "no answer" };
        for (const [looks, did] of [[[leave], ["look"]], [[use, leave], ["look", "start", "look"]]] as const) {
            const f = fixture(false, [...looks]);
            expect(() => f.run()).toThrow("left: no answer");
            expect(f.state.did).toEqual(did);
        }
    });
});

describe("a new one in its place", () => {
    it.each([true, false])("needs a yes and nobody else who uses it (running: %s)", running => {
        const refused = new Error("nobody agreed");
        let f = fixture(running, [anew]);
        expect(() => f.run({ assertReplacementApproved: () => { throw refused; } })).toThrow(refused);
        expect(f.state.did).toEqual(["look", "try"]);

        f = fixture(running, [anew], { assertNewOneCanStart: () => { throw refused; } });
        expect(() => f.run()).toThrow(refused);
        expect(f.yes).not.toHaveBeenCalled();
        expect(f.state.did).toEqual(["look"]);

        f = fixture(running, [anew]);
        expect(() => f.run({ replacementGuard: () => false })).toThrow(`${running ? "running" : "stopped"}: it may do everything`);
        expect(f.yes).not.toHaveBeenCalled();
        expect(f.state.did).toEqual(["look"]);

        f = fixture(running, [anew]);
        expect(f.run()).toEqual({ kind: "continue-to-create" });
        expect(f.yes).toHaveBeenCalledExactlyOnceWith({ containerId: id, running, reason: "it may do everything" });
        expect(f.state.did).toEqual(["look", "try", "recreating", ...running ? ["stop"] : [], "remove"]);
        expect(f.onRecreate).toHaveBeenCalledOnce();
    });

    it("comes once, even when the guard runs the change twice", () => {
        const f = fixture(false, [anew]);
        f.run({ replacementGuard: change => { change(); change(); return true; } });
        expect(f.state.did.filter(step => step === "remove")).toHaveLength(1);
        expect(f.onRecreate).toHaveBeenCalledOnce();
    });

    it("does not come when it cannot be proved that CCC made the old one", () => {
        const f = fixture(false, [anew], { managedIdentity: () => null });
        expect(() => f.run()).toThrow("left: nobody can prove");
        expect(f.yes).not.toHaveBeenCalled();
        expect(f.state.did).toEqual(["look"]);
    });

    it("does not come when somebody else started the old one, or it does not stop", () => {
        let f = fixture(false, [anew]);
        expect(() => f.run({ replacementGuard: change => { f.state.running = true; change(); return true; } })).toThrow("running: it may do everything");
        expect(f.yes).not.toHaveBeenCalled();
        f = fixture(false, [anew]);
        expect(() => f.run({ assertReplacementApproved: () => { f.state.running = true; } })).toThrow("running: it may do everything");
        expect(f.state.did).toEqual(["look", "try", "recreating"]);
        f = fixture(true, [anew], { stop: () => undefined });
        expect(() => f.run()).toThrow("running: it may do everything");
        expect(f.state.exists).toBe(true);
    });

    it("comes also for one that only showed after its start here that it does not fit", () => {
        let f = fixture(false, [use, anew]);
        expect(f.run()).toEqual({ kind: "continue-to-create" });
        expect(f.yes).toHaveBeenCalledExactlyOnceWith({ containerId: id, running: true, reason: "it may do everything" });
        expect(f.state.did).toEqual(["look", "start", "look", "try", "recreating", "stop", "remove"]);
        f = fixture(false, [use, anew]);
        expect(() => f.run({ replacementGuard: () => false })).toThrow("running: it may do everything");
        expect(f.state.did).toEqual(["look", "start", "look"]);
    });

    it("does not come when a folder is replaced while the user thinks", () => {
        const moved = new Error("another folder");
        let answered = false;
        const f = fixture(true, [anew], { assertSources: () => { if (answered) throw moved; return undefined; } });
        expect(() => f.run({ assertReplacementApproved: () => { answered = true; } })).toThrow(moved);
        expect(f.state.did).toEqual(["look", "try"]);
    });

    it("is offered with the engine's words when the old one cannot be started", () => {
        const f = fixture(false, [use], { start: () => "no such path" });
        expect(f.run()).toEqual({ kind: "continue-to-create" });
        expect(f.yes.mock.calls[0][0].reason).toBe("the engine cannot start it: no such path");
    });
});

describe("a running container whose folder was replaced", () => {
    it("is started again without a question, because no files are lost", () => {
        const f = fixture(true, [restart, use]);
        expect(f.run()).toEqual({ kind: "joined", containerId: id });
        expect(f.state.did).toEqual(["look", "restarting", "stop", "look", "start", "look", "synchronize", "finish"]);
        expect(f.yes).not.toHaveBeenCalled();
    });

    it("is refused while another session uses it, or when this start did not see it running", () => {
        let f = fixture(true, [restart]);
        expect(() => f.run({ replacementGuard: () => false })).toThrow("running: another folder is there");
        f = fixture(true, [restart]);
        expect(() => f.run({ initiallyRunningContainerId: undefined })).toThrow("running: another folder is there");
        expect(f.state.did).not.toContain("stop");
    });

    it("is not started again and again", () => {
        const f = fixture(true, [restart]);
        expect(() => f.run()).toThrow("left: another folder is there");
        expect(f.state.did.filter(step => step === "stop")).toHaveLength(1);
    });
});
