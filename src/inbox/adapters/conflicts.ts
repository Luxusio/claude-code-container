import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readFileNow } from "@ccc/safe-files";
import { namedPlace } from "../../real-path.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { Inbox } from "../application/index.js";

const feature = "git", together = 4;
/** Of a file that only names a folder. */
const longestLink = 64 * 1024;
const names = {merge:"병합",rebase:"리베이스","cherry-pick":"체리픽",revert:"되돌리기"};

/** What Git keeps while a merge, rebase or series is not finished. */
const unfinished = ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-merge","rebase-apply","sequencer"];
/** A look at files instead of a Git process, because most folders never have a conflict. True if in doubt: then Git decides.
 *  Undefined: no repository. */
export function maybeUnfinished(folder: string): boolean | undefined {
    try {
        let at = folder;
        while (!existsSync(join(at,".git"))) {
            if (dirname(at) === at) return undefined;
            at = dirname(at);
        }
        const link = join(at,".git");
        // A worktree or submodule has a file that names its Git folder.
        const named = statSync(link).isDirectory() ? link : /^gitdir: ([^\r\n]+)\r?$/m.exec(readFileNow(link,longestLink).toString("utf8"))?.[1];
        const directory = named && namedPlace(at,named);
        return !directory || !existsSync(directory) || unfinished.some(name => existsSync(join(directory,name)));
    } catch { return true; }
}

/** One notice for each stop of a merge or rebase at a conflict, whoever started it. It closes when nothing conflicts any more. */
export function conflictNotices(inbox: Inbox, {projects,services}: FeatureContext, active: () => boolean) {
    let running: Promise<void> | undefined, again = false;
    async function look() {
        const git = services.git;
        if (!git?.unfinished || !active()) return;
        const open = new Map(inbox.list().filter(n => n.source.feature === feature && n.state === "open").map(n => [n.source.id,n]));
        const targets = projects.list().flatMap(p => p.checkouts.filter(c => c.state === "ready").map(c => ({project:p.id,id:c.id,path:c.path,name:basename(c.path)})));
        const connected = new Set(projects.list(true).flatMap(p => p.checkouts.map(c => c.id)));
        for (const [id,n] of open) if (!connected.has(id)) inbox.close(n.key);
        const queue = targets.values();
        await Promise.all(Array.from({length:together},async () => {
            for (const {project,id,path,name} of queue) {
                let key: string | undefined, title = "";
                // No repository, or it cannot be read now: nothing is known, so nothing changes.
                try {
                    const maybe = maybeUnfinished(path);
                    if (maybe === undefined) continue;
                    const found = maybe ? await git.unfinished!(project,id) : undefined;
                    // The next conflict of a rebase is news, also when nobody saw the step between. HEAD alone does not tell:
                    // it stays when the resolved commit became empty. The applied commit alone does not either: it can be applied again elsewhere.
                    if (found?.conflicted) { key = "git:" + id + ":" + [(await git.summary(project,id)).head,found.current].filter(Boolean).join(":"); title = name + ": " + names[found.operation] + " 중 충돌이 생겼습니다"; }
                } catch { continue; }
                if (!active()) return;
                const before = open.get(id);
                if (before && before.key !== key) inbox.close(before.key);
                if (key) inbox.raise({key,kind:"conflict",project,title,source:{feature,id}});
            }
        }));
    }
    /** Never two at once. A change during a look is looked at afterwards. */
    return function check(): Promise<void> {
        if (running) { again = true; return running; }
        return running = (async () => { do { again = false; await look(); } while (again); })().finally(() => { running = undefined; });
    };
}
