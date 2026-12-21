import { IntegrationError, type MergeRequest, type NewMergeRequest } from "../domain/index.js";
import type { MergeRequests } from "../ports/index.js";

/** Creates at most one merge request for a source and target, also when the answer to the creation is lost. */
export async function ensureMergeRequest(service: MergeRequests, request: NewMergeRequest, wait: (milliseconds: number) => Promise<void>): Promise<MergeRequest> {
    const {repository,source,target} = request;
    if (source === target) throw new IntegrationError("invalid","작업 브랜치와 대상 브랜치가 같습니다.");
    const before = await service.list(repository,source,target);
    const ours = (all: MergeRequest[]) => all.find(m => m.state === "open" && m.target === target);
    const open = ours(before);
    if (open) return open;
    try { return await service.create(request); }
    catch (error) {
        if (!(error instanceof IntegrationError) || (error.code !== "unconfirmed" && error.code !== "exists")) throw error;
        // Look, never create again. The service may still be working on the first request.
        for (const pause of error.code === "exists" ? [0] : [0,1000,3000]) {
            if (pause) await wait(pause);
            const now = await service.list(repository,source,target).catch(() => []);
            const made = ours(now) ?? now.find(m => m.target === target && !before.some(b => b.id === m.id));
            if (made) return made;
        }
        if (error.code === "exists") throw error;
        throw new IntegrationError("unconfirmed","만들기 결과를 확인하지 못했습니다. 원격 저장소를 확인한 뒤 다시 시도하세요.");
    }
}
/** What became of a creation without an answer. `repeatable`: sending it again can never add a second one. */
export async function findCreated(service: MergeRequests, request: NewMergeRequest, repeatable: boolean): Promise<{result: MergeRequest} | "not-done" | undefined> {
    const all = await service.list(request.repository,request.source,request.target);
    const open = all.find(m => m.state === "open" && m.target === request.target);
    // A closed one may be older or may be ours, and one for another target may hide ours. The service may also still be working on it. Only the user can tell.
    return open ? {result:open} : all.length || !repeatable ? undefined : "not-done";
}
