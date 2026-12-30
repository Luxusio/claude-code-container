import { createIntents } from "../app/change";
import type { App } from "../app/contract";

export { isRepairable as repairable } from "../../src/environment/domain/engine-causes.js";
export const repairLabel = "Docker 문제를 AI에게 맡기기";

/** Opens a session in which an agent finds out why Docker does not work, and repairs it with the user. */
export function repairs(app: App, shown?: (at: {project: string; checkout?: string}) => boolean) {
    const asking = createIntents(), busy = new Set<string>();
    return async (project: string, checkout?: string) => {
        const at = {project,...(checkout ? {checkout} : {})}, key = JSON.stringify(at);
        if (busy.has(key)) return;
        busy.add(key);
        try {
            const {value,told} = await app.change({about:"Docker 해결",of:at,...(shown ? {shown:() => shown(at)} : {}),done:() => "Docker를 살펴볼 AI 세션을 시작했습니다.",run:send => asking(key).run(at,requestId => send<{session: string}>("environmentRepair",{...at,requestId}))});
            if (!told && (!shown || shown(at))) app.select({project,session:value.session});
        } catch (error) { app.failed(error); }
        finally { busy.delete(key); }
    };
}
