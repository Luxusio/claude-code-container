import { basename } from "node:path";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { Inbox } from "../application/index.js";

const feature = "git", together = 4;
const names = {merge:"병합",rebase:"리베이스","cherry-pick":"체리픽",revert:"되돌리기"};

/** One notice for each stop of a merge or rebase at a conflict, whoever started it. It closes when nothing conflicts any more. */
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
                let key: string | undefined, title = "";
                // No repository, or it cannot be read now: nothing is known, so nothing changes.
                try {
                    const found = await git.unfinished!(project,id);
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
