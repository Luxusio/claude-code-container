import { createIntent } from "../app/change";
import type { App } from "../app/contract";

export { isRepairable as repairable } from "../../src/environment/domain/engine-causes.js";
export const repairLabel = "Docker 문제를 AI에게 맡기기";

/** Opens a session in which an agent finds out why Docker does not work, and repairs it with the user. */
export function repairs(app: App) {
    const asking = createIntent();
    let busy = false;
    return async (project: string) => {
        if (busy) return;
        busy = true;
        try {
            const {value,told} = await app.change({about:"Docker 해결",of:{project},done:() => "Docker를 살펴볼 AI 세션을 시작했습니다.",run:send => asking.run(project,requestId => send<{session: string}>("environmentRepair",{project,requestId}))});
            if (!told) app.select({project,session:value.session});
        } catch (error) { app.failed(error); }
        finally { busy = false; }
    };
}
