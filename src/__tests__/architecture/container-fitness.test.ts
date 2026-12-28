import { describe, expect, it } from "vitest";
import { containerFitness, type ContainerFacts, type FolderFact } from "../../container/domain/container-fitness.js";

const folder: FolderFact = { place: "/home/ccc/.claude", source: "ours", writable: true, readOnlyExpected: false, current: "yes" };
const good: ContainerFacts = {
    ours: true, running: false, shape: 1, sameUser: true, privileged: false, foreignDevices: [],
    engineSocket: false, engineSocketAllowed: false, cutOff: false, folders: [folder],
};
const fitness = (facts: Partial<ContainerFacts>, lowest = 1) => containerFitness({ ...good, ...facts }, lowest);
const at = (change: Partial<FolderFact>) => ({ folders: [folder, { ...folder, place: "/p", ...change }] });

describe("whether an existing container is used", () => {
    it.each<[string, Partial<ContainerFacts>]>([
        ["it has everything", {}],
        ["it runs and has everything", { running: true }],
        ["it lacks folders that a new one would get", { folders: [] }],
        ["it may use the engine, as the user allowed", { engineSocket: true, engineSocketAllowed: true }],
        ["its folder was replaced while it stood still, because a start binds the new one", at({ current: "replaced" })],
        ["nobody can compare a folder while it stands still", at({ current: "unknown" })],
    ])("uses it: %s", (_name, facts) => {
        expect(fitness(facts)).toEqual({ kind: "use", running: facts.running ?? false });
    });

    it.each<[string, string, Partial<ContainerFacts>]>([
        ["access", "may do everything", { privileged: true }],
        ["access", "can control Docker", { engineSocket: true }],
        ["access", "/dev/sda", { foreignDevices: ["/dev/sda"] }],
        ["access", "at /p", at({ source: "foreign" })],
        ["user", "another user ID", { sameUser: false }],
        ["shape", "no longer works", { shape: undefined }],
        ["shape", "no longer works", { shape: 0 }],
    ])("wants a new one because of %s: %s", (because, reason, facts) => {
        for (const running of [false, true]) {
            expect(fitness({ ...facts, running })).toEqual({ kind: "anew", because, reason: expect.stringContaining(reason) as string });
        }
    });

    it("lets one write where it only reads now for as long as it runs", () => {
        expect(fitness({ running: true, ...at({ readOnlyExpected: true }) })).toEqual({ kind: "use", running: true });
        expect(fitness(at({ readOnlyExpected: true }))).toEqual({ kind: "anew", because: "access", reason: expect.stringContaining("an older CCC made it") as string });
    });

    it("uses one that cannot reach CCC only for as long as it runs", () => {
        expect(fitness({ cutOff: true, running: true })).toEqual({ kind: "use", running: true });
        expect(fitness({ cutOff: true })).toEqual({ kind: "anew", because: "network", reason: expect.stringContaining("cannot reach CCC") as string });
    });

    it("offers Docker access only where that keeps the container", () => {
        const reason = (facts: Partial<ContainerFacts>) => (fitness({ engineSocket: true, ...facts }) as { reason: string }).reason;
        expect(reason({})).toContain("ccc docker-access on");
        expect(reason({ sameUser: false })).toBe("it can control Docker on this computer");
    });

    it("wants a new one when the engine cannot start it", () => {
        expect(containerFitness({ kind: "refused-start", startFailure: "no such mount" }))
            .toEqual({ kind: "anew", because: "start", reason: "the engine cannot start it: no such mount" });
    });

    it("restarts one that runs with a folder that was replaced since", () => {
        expect(fitness({ running: true, ...at({ current: "replaced" }) })).toEqual({ kind: "restart", reason: expect.stringContaining("/p") as string });
    });

    it.each<[string, Partial<ContainerFacts>]>([
        ["somebody else's", { ours: false, privileged: true, shape: 0 }],
        ["no answer whose it is", { ours: undefined }], ["no answer whether it runs", { running: undefined }],
        ["no answer about its rights", { privileged: undefined }], ["no answer about its user", { sameUser: undefined }],
        ["no list of folders", { folders: undefined }], ["no list of devices", { foreignDevices: undefined }],
        ["a source that nobody could read", at({ source: "unknown" })],
        ["a folder that nobody could compare while it runs", { running: true, ...at({ current: "unknown" }) }],
    ])("changes nothing: %s", (_name, facts) => {
        expect(fitness(facts).kind).toBe("leave");
    });

    it("takes a container without a number, as long as no version needs one", () => {
        expect(fitness({ shape: undefined }, 0)).toEqual({ kind: "use", running: false });
    });
});
