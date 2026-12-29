import type { LinkState, RemoteProject, RemoteSession } from "../../src/computer/domain/index.js";
import type { App } from "./contract";

export interface Computer { id: string; name: string; address: string; state: LinkState; /** Another one after each connecting and each start of CCC here. */ number?: string; projects: RemoteProject[]; recent: RemoteSession[] }

/** The other computers whose projects stand in the side bar. */
export function createComputers(app: Pick<App,"request" | "onEvents">) {
    const listeners = new Set<() => void>();
    let name = "", all: Computer[] = [], reading = false, again = false;
    async function read() {
        if (reading) { again = true; return; }
        reading = true;
        try {
            do {
                again = false;
                ({name,computers:all} = await app.request("computerList"));
                for (const listener of [...listeners]) listener();
            } while (again);
        } catch { /* The page says that the server is away. The next event or connection reads again. */ }
        finally { reading = false; }
    }
    app.onEvents(["computer.changed"],() => void read());
    return {read,/** Of this computer. */ name:() => name,all:() => all,find:(id: string) => all.find(c => c.id === id),
        on(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }};
}
export type Computers = ReturnType<typeof createComputers>;
