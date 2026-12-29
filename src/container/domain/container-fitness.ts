/** Raised by hand, when containers made before can truly not work with this CCC any more. A container without a number counts as 0. */
export const CONTAINER_SHAPE = 1, LOWEST_SHAPE = 0;

/** A folder or file of this computer in a container, compared with the places that CCC gives this project and profile, now or in an earlier version. */
export interface FolderFact {
    place: string;
    /** "foreign": another source than any that CCC would give there. "unknown": the engine or the disk gave no clear answer. */
    source: "ours" | "foreign" | "unknown";
    writable: boolean;
    /** It may only be read there. A container that could write there is still used for as long as it runs. */
    readOnlyExpected: boolean;
    /** What a running container writes to is no longer what stands at that path on the computer. "unknown": it could not be compared. */
    current: "yes" | "replaced" | "unknown";
}

/** Everything that decides about an existing container, from one look at it. A missing answer is `undefined`, never a guess. */
export interface ContainerFacts {
    /** Its ID, the label of CCC and the project path are the expected ones. */
    ours: boolean | undefined;
    running: boolean | undefined;
    /** Its label `ccc.shape`. */
    shape: number | undefined;
    sameUser: boolean | undefined;
    privileged: boolean | undefined;
    /** Devices and groups of the computer that CCC would not give it. */
    foreignDevices: readonly string[] | undefined;
    engineSocket: boolean;
    engineSocketAllowed: boolean;
    /** It has a network of its own, where only that of this computer lets sessions reach CCC. */
    cutOff: boolean;
    folders: readonly FolderFact[] | undefined;
}

/** `leave`: nothing is started, stopped or removed. `anew`: only after a yes. `restart`: loses no files. */
export type ContainerFitness =
    | { kind: "use"; running: boolean }
    | { kind: "leave" | "restart"; reason: string }
    | { kind: "anew"; because: "access" | "network" | "user" | "shape" | "start"; reason: string };

/** The engine could not start a container that was fit for use, and said this. */
export interface RefusedStart { kind: "refused-start"; startFailure: string }

const older = "an older CCC made it, with other access to the folders of this computer";

/** The only place that decides whether a container is used as it is. That CCC would make it differently today is no reason. */
export function containerFitness(facts: ContainerFacts | RefusedStart, lowestShape = LOWEST_SHAPE): ContainerFitness {
    const leave = (reason: string): ContainerFitness => ({ kind: "leave", reason });
    if ("startFailure" in facts) return { kind: "anew", because: "start", reason: `the engine cannot start it: ${facts.startFailure}` };
    if (facts.ours === false) return leave("it is not the container that CCC made for this project");
    const { folders, foreignDevices } = facts;
    if (facts.ours === undefined || facts.running === undefined || facts.privileged === undefined || facts.sameUser === undefined
        || !folders || !foreignDevices) return leave("the engine did not say everything about it");

    const access = facts.privileged ? "it may do everything on this computer"
        : facts.engineSocket && !facts.engineSocketAllowed ? "it can control Docker on this computer"
            // Not as a way to keep one that would have to be made anew all the same, at the latest once it stops.
            + (containerFitness({ ...facts, running: false, engineSocketAllowed: true }, lowestShape).kind === "anew" ? "" : ". To allow that for this project instead: ccc docker-access on")
        : foreignDevices.length ? `it has the device ${foreignDevices[0]}`
        : folders.filter(folder => folder.source === "foreign").map(folder => `it has another folder of this computer at ${folder.place}`)[0]
            ?? (!facts.running && folders.some(folder => folder.writable && folder.readOnlyExpected) ? older : undefined);
    if (access) return { kind: "anew", because: "access", reason: access };
    if (facts.cutOff && !facts.running) return { kind: "anew", because: "network", reason: "it was made with a network of its own, from which sessions cannot reach CCC on this computer" };
    if (!facts.sameUser) return { kind: "anew", because: "user", reason: "it was made for another user ID, so files would get the wrong owner" };
    if ((facts.shape ?? 0) < lowestShape) return { kind: "anew", because: "shape", reason: "this version of CCC no longer works with it" };

    const unknown = folders.find(folder => folder.source === "unknown" || facts.running && folder.current === "unknown");
    if (unknown) return leave(`CCC could not tell which folder it has at ${unknown.place}`);
    const replaced = facts.running ? folders.find(folder => folder.current === "replaced") : undefined;
    if (replaced) return { kind: "restart", reason: `another folder is on this computer now than the one it has at ${replaced.place}` };
    return { kind: "use", running: facts.running };
}

/** What an older container that is used does without, and how to get a new one. Undefined: nothing. */
export function olderContainerNote(older: { madeBy?: string; version: string; sharedTools: boolean; cutOff: boolean; withoutDocker: boolean; otherKvmGroup: boolean; without: readonly string[] }): string | undefined {
    const lacks = [
        ...older.madeBy !== older.version ? [`has the system and browser of ${older.madeBy ? `CCC ${older.madeBy}` : "an earlier CCC"}`] : [],
        ...older.sharedTools ? ["shares the sign-ins and conversations of Gemini, Antigravity and OpenCode with this computer, while you sign in to them once in a new one, and the conversations of OpenCode from this one can then only be read (opencode export <id>), not continued"] : [],
        ...older.cutOff ? ["has a network of its own, from which sessions cannot reach CCC on this computer"] : [],
        ...older.withoutDocker ? ["was made without Docker access"] : [],
        ...older.otherKvmGroup ? ["may not start virtual machines, because it does not have the group that /dev/kvm of this computer has now"] : [],
        ...older.without.length ? [`was made without ${older.without.join(", ")}`] : [],
    ];
    return lacks.length ? `The container of this project goes on as it is. It ${lacks.join("; it ")}. `
        + "For a new one: ccc rm, then ccc. What was installed or saved in this one outside of the project is lost then." : undefined;
}
