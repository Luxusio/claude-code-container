import { changeAttached } from "../../container/adapters/attached-folders.js";
import { getContainerIdentity, getContainerName, withProjectContainerStateLockAsync } from "../../docker.js";
import { placeInContainer } from "../../folder-access.js";
import { normalizeProfile } from "../../home-layout.js";
import { listProfiles } from "../../profile.js";
import type { FolderChange } from "../domain/environment.js";

/** Opens or closes a folder of the computer in the running containers of a project. Others get or miss it at their next start. */
export async function changeFolder({root,path,open,readonly}: FolderChange): Promise<number> {
    const target = placeInContainer(path);
    return withProjectContainerStateLockAsync(() => {
        let changed = 0;
        for (const profile of listProfiles()) {
            const container = getContainerIdentity(getContainerName(root,normalizeProfile(profile)));
            if (!container?.running) continue;
            changeAttached(container.containerId,before => {
                const others = before.filter(f => f.target !== target);
                return open ? [...others,{host:path,target,...(readonly ? {readonly:true} : {})}] : others;
            });
            changed++;
        }
        return changed;
    });
}
