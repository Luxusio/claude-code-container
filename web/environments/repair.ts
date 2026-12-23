import type { App } from "../app/contract";

/** What an agent on this computer can look into. A choice of Podman is one of the server itself, so it is not among them. */
export const repairable = (code: string) => code === "engine-missing" || code === "engine-unavailable";
export const repairLabel = "AI에게 맡기기";

/** Opens a session in which an agent finds out why Docker does not work, and repairs it with the user. */
export function repairs(app: App) {
    // Pressing again after a lost answer repeats the same request.
    let requestId = crypto.randomUUID(), busy = false;
    return async (project: string) => {
        if (busy) return;
        busy = true;
        try {
            const {value,told} = await app.change({about:"Docker 해결",of:{project},done:() => "Docker를 살펴볼 AI 세션을 시작했습니다.",run:send => send<{session: string}>("environmentRepair",{project,requestId})});
            requestId = crypto.randomUUID();
            if (!told) app.select({project,session:value.session});
        } catch (error) { app.failed(error); }
        finally { busy = false; }
    };
}
