/** The names that CCC gives. Anything else on the engine belongs to somebody else, also if its name begins with "ccc-". */
export const MANAGED_CONTAINER_NAME_PATTERN =
    /^ccc-[a-z0-9-]*-[a-f0-9]{12}(?:--p--([a-z0-9][a-z0-9_.-]{0,63}))?$/;

const LAB_STATE_ENDING = "-lab-state";

export function labStateVolumeName(containerName: string): string {
    return containerName + LAB_STATE_ENDING;
}

export function isManagedVolumeName(name: string): boolean {
    return /^ccc-(?:mise-cache|codex-packages)(?:-v[a-zA-Z0-9.]+-(?:host|podman-keep-id|desktop)-[0-9]+-[0-9]+)?$/.test(name)
        || name.endsWith(LAB_STATE_ENDING) && MANAGED_CONTAINER_NAME_PATTERN.test(name.slice(0, -LAB_STATE_ENDING.length));
}
