/** Raised by hand, when containers made before can truly not work with this CCC any more. A container without a number counts as 0. */
export const CONTAINER_SHAPE = 1, LOWEST_SHAPE = 0;

/** A folder or file of this computer in a container, compared with the places that CCC gives this project and profile, now or in an earlier version. */
export interface FolderFact {
    place: string;
    /** "foreign": another source than any that CCC would give there. "unknown": the engine or the disk gave no clear answer. */
    source: "ours" | "foreign" | "unknown";
    writable: boolean;
    /** CCC would only let it be read there, and never made it writable in an earlier version either. */
    readOnlyExpected: boolean;
    /** What a running container has there is no longer what stands at that path on the computer. "unknown": it could not be compared. */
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
    folders: readonly FolderFact[] | undefined;
    /** What the engine said when it could not start the container. */
    startFailure?: string;
}

/** `leave`: nothing is started, stopped or removed. `anew`: only after a yes. `restart`: loses no files. */
export type ContainerFitness =
    | { kind: "use" }
    | { kind: "leave" | "restart"; reason: string }
    | { kind: "anew"; because: "access" | "user" | "shape" | "start"; reason: string };

/** The only place that decides whether a container is used as it is. That CCC would make it differently today is no reason. */
export function containerFitness(facts: ContainerFacts, lowestShape = LOWEST_SHAPE): ContainerFitness {
    const leave = (reason: string): ContainerFitness => ({ kind: "leave", reason });
    if (facts.ours === false) return leave("it is not the container that CCC made for this project");
    const { folders, foreignDevices } = facts;
    if (facts.ours === undefined || facts.running === undefined || facts.privileged === undefined || facts.sameUser === undefined
        || !folders || !foreignDevices) return leave("the engine did not say everything about it");

    const access = facts.privileged ? "it may do everything on this computer"
        : facts.engineSocket && !facts.engineSocketAllowed ? "it can control the container engine of this computer"
        : foreignDevices.length ? `it has the device ${foreignDevices[0]}`
        : folders.filter(folder => folder.source === "foreign").map(folder => `it has another folder of this computer at ${folder.place}`)[0]
            ?? folders.filter(folder => folder.writable && folder.readOnlyExpected).map(folder => `it can write in ${folder.place}`)[0];
    if (access) return { kind: "anew", because: "access", reason: access };
    if (!facts.sameUser) return { kind: "anew", because: "user", reason: "it was made for another user ID, so files would get the wrong owner" };
    if ((facts.shape ?? 0) < lowestShape) return { kind: "anew", because: "shape", reason: "this version of CCC no longer works with it" };
    if (facts.startFailure !== undefined) return { kind: "anew", because: "start", reason: `the engine cannot start it (${facts.startFailure})` };

    const unknown = folders.find(folder => folder.source === "unknown" || facts.running && folder.current === "unknown");
    if (unknown) return leave(`CCC could not tell which folder it has at ${unknown.place}`);
    const replaced = facts.running ? folders.find(folder => folder.current === "replaced") : undefined;
    if (replaced) return { kind: "restart", reason: `another folder is on this computer now than the one it has at ${replaced.place}` };
    return { kind: "use" };
}
