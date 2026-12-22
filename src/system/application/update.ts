import { decide, settledUpdate, type Installation } from "../domain/update.js";
import type { UpdatePorts } from "../ports/system.js";

export function createUpdate(ports: UpdatePorts, running: Installation) {
    let seen: Installation | undefined = running, update: Installation | undefined, restarting: Promise<void> | undefined;

    async function restart() {
        const [ready,owner,holds] = await Promise.all([ports.ready(),ports.owner(),ports.sessions()]);
        const decision = decide(ready,holds && {live:holds.live.length,ended:holds.ended},typeof owner === "string" ? undefined : owner.release);
        if (!decision.go) throw ports.held(decision.reason,holds?.live ?? []);
        if (decision.replaceOwner !== "no" && !await ports.retireOwner() && decision.replaceOwner === "must")
            throw ports.held("sessions",(await ports.sessions())?.live ?? []);
        ports.replace();
    }
    return {
        running,
        pending: () => update,
        /** Looks at the installed files. Cheap enough to repeat. */
        look() {
            const now = ports.installed(), found = settledUpdate(running,seen,now);
            seen = now;
            if (update && now?.stamp === running.stamp) {
                update = undefined;
                ports.withdrawn();
            }
            if (!found || found.stamp === update?.stamp) return;
            update = found;
            ports.found(found);
        },
        /** Resolves when this server is about to end. Two requests end it once. */
        restart: () => restarting ??= restart().catch(error => { restarting = undefined; throw error; }),
    };
}
