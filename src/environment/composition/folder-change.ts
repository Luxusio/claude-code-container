import { tooDeep } from "../../container/domain/folder-depth.js";
import { changeAttached, FolderInUseError } from "../../container/adapters/attached-folders.js";
import { getContainerIdentity, getContainerName, isContainerExists, withProjectContainerStateLockAsync } from "../../docker.js";
import { placeInContainer } from "../../folder-access.js";
import { normalizeProfile } from "../../home-layout.js";
import { listProfiles } from "../../profile.js";
import type { FolderChange } from "../domain/environment.js";

/** Opens or closes a folder of the computer in the running containers of a project. Others get or miss it at their next start. */
export async function changeFolder({root,path,open,readonly}: FolderChange): Promise<number> {
    const deep = open ? tooDeep(path) : undefined;
    if (deep) throw new Error(deep.message.split("\n")[0] + " Move it to a shorter path.");
    const target = placeInContainer(path);
    return withProjectContainerStateLockAsync(() => {
        let changed = 0;
        const problems: unknown[] = [];
        // One container that does not answer must not keep the folder open in the others.
        for (const profile of listProfiles()) try {
            const name = getContainerName(root,normalizeProfile(profile)), container = getContainerIdentity(name);
            if (!container && isContainerExists(name)) throw new Error("Docker does not answer, so CCC cannot tell whether a container runs. Start Docker and try again.");
            if (!container?.running) continue;
            changeAttached(container.containerId,before => {
                const others = before.filter(f => f.target !== target);
                return open ? [...others,{host:path,target,...(readonly ? {readonly:true} : {})}] : others;
            },open ? undefined : target);
            changed++;
        } catch (error) { problems.push(error); }
        if (problems.length) throw problems.find(p => !(p instanceof FolderInUseError)) ?? problems[0];
        return changed;
    });
}
