import type { SavedCoordinator } from "../../agent/adapters/server.js";
import { readCoordinator, setCoordinatorAside } from "../adapters/state.js";
import type { InboxService } from "../presentation/services.js";

interface Ports { name(project: string): string; inbox(): InboxService | undefined; report(error: unknown): void }

/** Reads the agent links of a project before its coordinator writes them for the first time.
 *  Links that nobody can read any more must not keep new agents out. Their file stays under another name.
 *  Those of a newer version stay where they are: that version can use them again. */
export function agentLinks({name,inbox,report}: Ports) {
    const told = new Set<string>();
    const newerKey = (project: string) => "agent-links-newer:" + project;
    function tell(project: string, key: string, text: string) {
        const title = name(project) + ": 에이전트 연결 정보를 읽지 못했습니다";
        try { inbox()?.raise({key,kind:"failed",project,title,text,source:{feature:"agent-links",id:project}}); }
        catch (error) { report(error); }
    }
    /** `known`: the port that running agents know. Throws `state-newer`. */
    return (project: string): {saved?: SavedCoordinator; known?: number} => {
        try {
            const saved = readCoordinator(project);
            try { inbox()?.close(newerKey(project)); } catch (error) { report(error); }
            return {saved,known:saved?.port};
        } catch (error) {
            const {code,message} = error as Error & {code?: string};
            if (code === "state-newer" && !told.has(project)) {
                told.add(project);
                tell(project,newerKey(project),"더 새로운 CCC가 저장한 정보입니다. 그 버전을 다시 설치하면 실행 중인 에이전트가 메시지를 계속 주고받습니다. "
                    + "그 전에는 이 프로젝트에서 에이전트를 시작할 수 없습니다. 셸은 쓸 수 있습니다.");
            }
            if (code !== "state-unreadable") throw error;
            const known = setCoordinatorAside(project);
            console.error(message + " It was set aside.");
            tell(project,"agent-links:" + project,"저장된 파일이 손상되어 따로 보관했습니다. 이미 실행 중인 에이전트는 계속 일하지만 메시지를 주고받지 못합니다. "
                + "메시지가 필요한 세션은 끝낸 뒤 다시 시작하세요.");
            return {known};
        }
    };
}
