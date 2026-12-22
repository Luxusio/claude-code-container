import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import type { Hold } from "../../terminal/application/hold.js";
import { foldersOf, inside } from "../adapters/session-folders.js";
import { checkoutsOf, type Folders } from "./session-place.js";

/** A start that no list shows yet. `folders`: the paths it works in. */
interface Start { project: string; checkouts: string[]; folders: string[] }

/** Keeps starts and the removal of folders apart. `beingRemoved`: folders that Git still deletes, also for a server that has ended. */
export function folderHolds(projects: Pick<Projects,"list">, beingRemoved: () => string[] = () => []) {
    const starting = new Set<Start>();
    /** Folders that are being taken from their project or removed. Each tells whether a start would use it. */
    const leaving = new Set<(start: Start) => boolean>();
    function keepOut(uses: (start: Start) => boolean) {
        if ([...starting].some(uses)) throw new ProjectError("in-use","이 폴더에서 세션이 시작되고 있습니다. 먼저 끝내세요.");
        leaving.add(uses);
        return () => { leaving.delete(uses); };
    }
    return {
        /** The folders stay connected until it is known whether a session uses them. */
        reserve(hold: Hold, project: string, place: Folders) {
            const connected = projects.list(true).find(p => p.id === project)?.checkouts ?? [], checkouts = checkoutsOf(place);
            const start = {project,checkouts,folders:foldersOf(connected,{checkouts,cwdRef:place.checkout.id,folder:place.folder})};
            const going = beingRemoved(), isGoing = start.folders.some(used => going.some(path => inside(path,used)));
            // Korean, because the page would explain this code with sessions that must end first.
            if (isGoing || [...leaving].some(uses => uses(start)))
                throw new ProjectError("in-use","이 폴더를 프로젝트에서 제거하는 중이라 세션을 시작하지 않았습니다. 폴더 목록을 확인한 뒤 다시 시도하세요.");
            const release = () => { starting.delete(start); };
            starting.add(start);
            hold.take({opened:release,never:release});
        },
        /** Whether a start that no list shows yet uses this folder. */
        isStarting:(project: string, checkout: string) => [...starting].some(s => s.project === project && s.checkouts.includes(checkout)),
        /** Nothing starts in this connected folder until the returned function is called. Every earlier start is in the list by then. */
        hold:(project: string, checkout: string) => keepOut(start => start.project === project && start.checkouts.includes(checkout)),
        /** The same for a folder that will be deleted: for every project, and also for the folders below it. */
        holdFolder:(path: string) => keepOut(start => start.folders.some(folder => inside(path,folder))),
    };
}
export type FolderHolds = ReturnType<typeof folderHolds>;
