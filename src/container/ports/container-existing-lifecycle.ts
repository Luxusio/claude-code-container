import type { ContainerFitness } from "../domain/container-fitness.js";
import type { ContainerReplacement } from "../domain/container-replacement.js";

export interface ExistingContainerIdentity {
    containerId: string;
    running: boolean;
}

export interface ExistingContainerListing {
    known: boolean;
    containerId: string | null;
}

export interface ContainerExistingLifecycleRequest {
    containerName: string;
    debug?: boolean;
    initiallyRunningContainerId?: string;
    /** Runs the change only while no other session owns the container, and answers whether it ran. */
    replacementGuard: (change: () => void) => boolean;
    /** Called right before the first change of a replacement. Throws unless the user agreed to it. */
    assertReplacementApproved: (replacement: ContainerReplacement) => void;
    onRecreate?: () => void;
}

export type ContainerExistingLifecycleResult =
    | { kind: "joined"; containerId: string }
    | { kind: "continue-to-create" };

export interface ContainerExistingLifecyclePorts {
    listContainer(name: string): ExistingContainerListing;
    identity(id: string): ExistingContainerIdentity | null;
    /** Only if it is proved, also by the folder that it has, that CCC made it for this project. */
    managedIdentity(id: string): ExistingContainerIdentity | null;
    /** Throws if a folder of the project or of CCC is no longer the one that this start began with. */
    assertSources(): undefined;
    fitness(id: string): ContainerFitness;
    /** Copies what CCC keeps up to date in every container. */
    synchronize(id: string): undefined;
    /** Answers what the engine said if it refused. Throws if nobody knows whether the container runs now. */
    start(id: string): string | undefined;
    /** Throws unless the engine can start a container now, with everything that a new one would get. `reason`: why there has to be one. */
    assertNewOneCanStart(reason: string): undefined;
    stop(id: string): undefined;
    remove(id: string): undefined;
    report(event: { kind: "matches" | "starting"; name: string } | { kind: "recreating" | "restarting"; reason: string }): undefined;
    /** The running container can neither be used nor changed now. `restart`: once it stands still it can be used again. */
    refuseRunning(reason: string, remedy: "anew" | "restart"): never;
    /** The stopped container cannot be used, and another session keeps it from being changed. */
    refuseStopped(reason: string): never;
    /** Nobody knows enough about this container to use or change it. */
    leave(id: string, reason: string): never;
    finish(id: string): undefined;
}
