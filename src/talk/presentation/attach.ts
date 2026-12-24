import { failed } from "../../failure/adapters/incidents.js";
import type { Projects } from "../../project/application/projects.js";
import { runningContainer } from "../../server/adapters/containers.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { Sessions } from "../../server/composition/sessions.js";
import { copyIntoContainer, keepFile } from "../adapters/attachments.js";

/** Puts a file where the agent of that session can read it, and answers with its path there. */
export const attachedFile = (projects: Projects, sessions: Pick<Sessions,"list">, container = runningContainer) => async (project: string, id: string, name: string, bytes: Buffer) => {
    try {
        const session = (await sessions.list(project)).sessions.find(s => s.id === id);
        if (!session || session.source !== "ccc" || session.mode !== "pty" || session.state !== "running") throw new ServerError("not-found","Refresh the session list.");
        const {environment,profile,cwdRef} = session.refs;
        if (environment !== "local" && environment !== "docker") throw new ServerError("unsupported","이 실행 환경에는 파일을 전달할 수 없습니다. 프로젝트 폴더에 넣고 @로 부르세요.");
        const root = projects.resolve(project,cwdRef).checkout.path;
        const there = environment === "docker" ? await container(root,root,profile === "default" ? undefined : profile) : undefined;
        const {path,own} = keepFile(project,name,bytes);
        return {status:200,body:{path:there ? await copyIntoContainer(there,own,name,bytes) : path}};
    } catch (error) { return failed(error,{action:"file",changes:true}); }
};
