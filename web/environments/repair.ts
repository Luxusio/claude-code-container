import { createIntents } from "../app/change";
import type { App } from "../app/contract";

export { isRepairable as repairable } from "../../src/environment/domain/engine-causes.js";
export const repairLabel = "Docker 문제를 AI에게 맡기기";

export interface Repairs {
    (project: string, checkout?: string): Promise<void>;
    busy(project: string, checkout?: string): boolean;
}
const keyOf = (project: string, checkout?: string) => JSON.stringify({project,...(checkout ? {checkout} : {})});

/** Opens a session in which an agent finds out why Docker does not work, and repairs it with the user. */
export function repairs(app: App, shown?: (at: {project: string; checkout?: string}) => boolean, changed?: () => void): Repairs {
    const asking = createIntents(), busy = new Set<string>();
    const run = (async (project: string, checkout?: string) => {
        const at = {project,...(checkout ? {checkout} : {})}, key = keyOf(project,checkout);
        if (busy.has(key)) return;
        busy.add(key);
        changed?.();
        try {
            const {value,told} = await app.change({about:"Docker 해결",of:at,...(shown ? {shown:() => shown(at)} : {}),done:() => "Docker를 살펴볼 AI 세션을 시작했습니다.",run:send => asking(key).run(at,requestId => send<{session: string}>("environmentRepair",{...at,requestId}))});
            if (!told && (!shown || shown(at))) app.select({project,session:value.session});
        } catch (error) { app.failed(error); }
        finally {
            busy.delete(key);
            changed?.();
        }
    }) as Repairs;
    run.busy = (project: string, checkout?: string) => busy.has(keyOf(project,checkout));
    return run;
}
