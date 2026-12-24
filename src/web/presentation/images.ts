import { failed } from "../../failure/adapters/incidents.js";
import type { Projects } from "../../project/application/projects.js";
import { runningContainer } from "../../server/adapters/containers.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { Sessions } from "../../server/composition/sessions.js";
import { keepImage, keepImageInContainer } from "../adapters/images.js";

/** Puts a pasted image where the program of that session can read it, and answers with its path there.
 *  The page then pastes the path, in order, like a terminal does for a dropped file. */
export const pastedImage = (projects: Projects, sessions: Pick<Sessions,"list">, container = runningContainer) => async (project: string, id: string, bytes: Buffer) => {
    try {
        const session = (await sessions.list(project)).sessions.find(s => s.id === id);
        if (!session || session.source !== "ccc" || session.mode !== "pty" || session.state !== "running") throw new ServerError("not-found","Refresh the session list.");
        const {environment,profile,cwdRef} = session.refs;
        if (environment.includes("/")) throw new ServerError("unsupported","이 실행 환경에는 이미지를 전달할 수 없습니다. 파일로 저장한 뒤 경로를 입력하세요.");
        if (environment !== "docker") return {status:200,body:{path:keepImage(bytes)}};
        const root = projects.resolve(project,cwdRef).checkout.path;
        return {status:200,body:{path:await keepImageInContainer(await container(root,root,profile === "default" ? undefined : profile),bytes)}};
    } catch (error) { return failed(error,{action:"image",changes:true}); }
};
