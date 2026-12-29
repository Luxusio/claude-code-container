import { portableSettings } from "../../home/presentation/settings.js";
import type { Provider } from "../../agent/domain/index.js";
import { ServerError } from "../adapters/errors.js";
import type { FeatureContext } from "./feature.js";

export interface NewWork { project: string; title: string; text: string; requestId: string; /** Without it: the default tool of the user. */ tool?: Provider; /** Without it: where the user chose for the project. */ place?: {environment: string; profile: string} }

/** The other tools do not ask the user anything while they work this way, so without a choice Claude does it for them. */
const usualTool = () => portableSettings().defaultTool === "codex" ? "codex" : "claude";

/** Opens a session with one complete piece of work, where the user chose for that project and with the permissions of its CLI. Whoever
 *  gives work away uses this: the main agent, a task of the user, a request for a review. The same request opens nothing twice. */
export async function startWork({sessions,services}: Pick<FeatureContext,"sessions" | "services">, {project,title,text,requestId,tool = usualTool(),place}: NewWork) {
    const {environment,profile} = place ?? services.environments?.standard(project) ?? {environment:"docker",profile:"default"};
    if (environment !== "docker" && environment !== "local") throw new ServerError("unsupported","이 프로젝트의 실행 환경에서는 일을 맡길 수 없습니다. 세션을 직접 시작하세요.");
    const {id} = await sessions.start({project,environment,runtime:tool,...(environment === "docker" ? {profile} : {}),origin:"automation",cols:120,rows:32,requestId,title,
        linked:true,prompt:{text,mode:"terminal"}});
    return {session:id,/** CCC can wake its CLI for a message. */ wakes:tool === "claude" && environment === "local"};
}
