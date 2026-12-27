import type { AgentHost, Gate } from "../ports/host.js";
import { AgentError, type Session } from "../domain/session.js";
import { mainAgent, operator } from "../domain/message.js";

/** Finds sessions of the user's other projects. Session IDs are unique, so an ID alone says where to look. */
export function createOutside(host: Pick<AgentHost, "others">) {
    const others = () => host.others?.() ?? [];
    function find(id: string) {
        for (const other of others()) {
            const session = other.gate.session(id);
            if (session) return {...other,session};
        }
        return undefined;
    }
    /** Whether both sides of a link are there. */
    const joined = (own: Session, id: string) => own.peers.includes(id) && find(id)?.session.peers.includes(own.id) === true;
    return {
        find,
        joined,
        /** The project of a session, for whoever works in another one. */
        projectOf:(id: string) => find(id)?.name(),
        /** The user and their main agent write to every project, and each one gives them room of its own. */
        sentBy:(from: string) => from === operator || from === mainAgent ? [] : others().flatMap(other => other.gate.sentBy(from)),
        /** The gate through which `own` reaches a session that its project does not know. */
        way(own: Session, id: string): Gate | undefined {
            const found = find(id);
            // Its project may still be starting, or its folder may be gone.
            if (!found && own.peers.includes(id)) throw new AgentError("unavailable","The project of that session cannot be reached now. Nothing was sent. Try again later.");
            return found?.gate;
        },
    };
}
