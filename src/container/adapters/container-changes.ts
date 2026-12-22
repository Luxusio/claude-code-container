import type { BoundNativeSpawnSync } from "../../container-runtime.js";

/** Every path that differs from the image, one per line. Caches make this tens of megabytes in a container that was used for a while.
 *  Undefined: the engine did not answer. */
export function containerChanges(spawnSync: BoundNativeSpawnSync, container: string): string | undefined {
    const {error,status,stdout} = spawnSync(["diff",container],
        {encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:60_000,killSignal:"SIGKILL",maxBuffer:256 * 1024 * 1024});
    return !error && status === 0 ? stdout : undefined;
}
