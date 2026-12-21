import { basename } from "node:path";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { Inbox } from "../application/index.js";

const feature = "git", together = 4;
const names = {merge:"병합",rebase:"리베이스","cherry-pick":"체리픽",revert:"되돌리기"};

/** One notice per checkout whose merge or rebase stopped at a conflict, whoever started it. It closes when the operation is over. */
export function conflictNotices(inbox: Inbox, {projects,services}: FeatureContext, active: () => boolean) {
    let running: Promise<void> | undefined, again = false;
    async function look() {
        const git = services.git;
        if (!git?.unfinished || !active()) return;
        const open = new Map(inbox.list().filter(n => n.source.feature === feature && n.state === "open").map(n => [n.source.id,n]));
        const targets = projects.list().flatMap(p => p.checkouts.filter(c => c.state === "ready").map(c => ({project:p.id,id:c.id,name:basename(c.path)})));
        const connected = new Set(projects.list(true).flatMap(p => p.checkouts.map(c => c.id)));
        for (const [id,n] of open) if (!connected.has(id)) inbox.close(n.key);
        const queue = targets.values();
        await Promise.all(Array.from({length:together},async () => {
            for (const {project,id,name} of queue) {
                let found;
                // No repository, or it cannot be read now: nothing is known, so nothing changes.
                try { found = await git.unfinished!(project,id); } catch { continue; }
                if (!active()) return;
                if (found?.conflicted) inbox.raise({key:"git:" + id,kind:"conflict",project,title:name + ": " + names[found.operation] + " 중 충돌이 생겼습니다",source:{feature,id}});
                else if (!found && open.has(id)) inbox.close(open.get(id)!.key);
            }
        }));
    }
    /** Never two at once. A change during a look is looked at afterwards. */
    return function check(): Promise<void> {
        if (running) { again = true; return running; }
        return running = (async () => { do { again = false; await look(); } while (again); })().finally(() => { running = undefined; });
    };
}
