import type { RuntimeName } from "../domain/container-runtime.js";

export interface ContainerRuntimeSelectionPorts {
    getExplicitOverride(): RuntimeName | null;
    getEnvironmentOverride(): string | undefined;
    isRuntimeAvailable(runtime: RuntimeName): boolean;
    /** Asked if none is available: one that is installed but does not run, and what it said. */
    describeBroken?(): { readonly runtime: RuntimeName; readonly said: string } | undefined;
}
