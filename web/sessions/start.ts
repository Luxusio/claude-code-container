import { createIntent, mayBeDone } from "../app/change";
import { page } from "../app/page";
import type { Session } from "../app/store";

export interface StartChoice { project: string; checkout?: string; checkouts?: string[]; environment: string; runtime: string; profile?: string; /** A connected account, only in Docker. */ account?: string; parent?: string; folder?: string; resumeOf?: string; /** Continues a conversation that the CLI keeps itself. */ conversation?: string; /** Opens a copy of that one. */ copy?: boolean; /** Copies the conversation of this session. */ forkOf?: string }

/** After these answers a session may exist. The same request asks for it again and opens nothing twice. */
export const undecided = (error: unknown) => mayBeDone(error) || ["offline","not-protected"].includes((error as {code?: string}).code ?? "");

/** Calling the result again repeats the same request as long as nobody knows whether it opened a session. */
export function startSession(choice: StartChoice) {
    const intent = createIntent(undecided);
    return async (): Promise<Session> => {
        const {connection,terminal,store} = page();
        const session = await intent.run("",requestId => connection.request<Session>("sessionStart",{...choice,client:terminal.client,requestId,cols:100,rows:30}));
        store.add(session);
        void store.loadSessions(choice.project);
        return session;
    };
}
