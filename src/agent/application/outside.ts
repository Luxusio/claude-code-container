import type { AgentHost } from "../ports/host.js";
import { AgentError, type Session } from "../domain/session.js";
import { mainAgent, operator, type Message } from "../domain/message.js";

/** What the coordinator of one project does for those of the user's other projects. Each project keeps the messages to its own sessions
 *  and its own side of a link, so both sides have to name each other before anything goes through. */
export interface Gate {
    session(id: string): Readonly<Pick<Session, "id" | "provider" | "phase" | "peers" | "job">> | undefined;
    deliver(from: string, to: string, text: string, messageId: string): Message;
    /** What a session of another project sent to sessions of this one. */
    sentBy(from: string): Message[];
    /** Adds this side of a link. False: it is not stored yet. */
    join(id: string, peer: string): boolean;
    /** Removes this side. `withdraw`: also what the other session sent and this one has not read. False: that is not stored yet. */
    part(id: string, peer: string, withdraw: boolean): boolean;
}
export interface Neighbour { name(): string; gate: Gate }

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
