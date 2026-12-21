import { IntegrationError, type MergeRequest, type NewMergeRequest } from "../domain/index.js";
import type { MergeRequests } from "../ports/index.js";

const openOne = (all: MergeRequest[], target: string) => all.find(m => m.state === "open" && m.target === target);
/** Listed only since the creation was sent. It may be merged or closed already. */
const newOne = (all: MergeRequest[], target: string, before: string[]) => all.find(m => m.target === target && !before.includes(m.id));
/** Creates at most one merge request for a source and target, also when the answer to the creation is lost. `sending` gets the IDs that were listed before, unless one for another target may hide older ones. */
export async function ensureMergeRequest(service: MergeRequests, request: NewMergeRequest, wait: (milliseconds: number) => Promise<void>, sending: (before?: string[]) => void = () => undefined): Promise<MergeRequest> {
    const {repository,source,target} = request;
    if (source === target) throw new IntegrationError("invalid","작업 브랜치와 대상 브랜치가 같습니다.");
    const all = await service.list(repository,source,target), before = all.map(m => m.id), open = openOne(all,target);
    if (open) return open;
    sending(all.every(m => m.target === target) ? before : undefined);
    try { return await service.create(request); }
    catch (error) {
        if (!(error instanceof IntegrationError) || (error.code !== "unconfirmed" && error.code !== "exists")) throw error;
        // Look, never create again. The service may still be working on the first request.
        for (const pause of error.code === "exists" ? [0] : [0,1000,3000]) {
            if (pause) await wait(pause);
            const now = await service.list(repository,source,target).catch(() => []);
            const made = openOne(now,target) ?? newOne(now,target,before);
            if (made) return made;
        }
        if (error.code === "exists") throw error;
        throw new IntegrationError("unconfirmed","만들기 결과를 확인하지 못했습니다. 원격 저장소를 확인한 뒤 다시 시도하세요.");
    }
}
/** What became of a creation without an answer. `repeatable`: sending it again can never add a second one. `before`: IDs that were listed when it was sent, if that is known. */
export async function findCreated(service: MergeRequests, request: NewMergeRequest, repeatable: boolean, before?: string[]): Promise<{result: MergeRequest} | "not-done" | undefined> {
    const {repository,source,target} = request, all = await service.list(repository,source,target);
    const made = openOne(all,target) ?? (before && newOne(all,target,before));
    // Without `before` a closed one may be older or may be ours, and one for another target may hide ours. The service may also still be working on it. Only the user can tell.
    return made ? {result:made} : all.length || !repeatable ? undefined : "not-done";
}
