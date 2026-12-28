import { readFileSync } from "node:fs";
import { failed } from "../../failure/adapters/incidents.js";
import type { Projects } from "../../project/application/projects.js";
import { runningContainer } from "../../server/adapters/containers.js";
import { ServerError } from "../../server/adapters/errors.js";
import { copyIntoContainer, copyKept, keepFile, keptFile, markSent } from "../adapters/attachments.js";
import { filesIn, withFiles } from "../domain/files.js";

/** Where words go: into a session, or into one that opens with them. */
export interface Destination { project?: string; environment?: string; profile?: string; checkout?: string }
/** Puts the files that a message names where its agent can read them, and gives the message with the paths there. */
export const createHandover = (projects: Pick<Projects,"resolve">, family = (project: string) => [project], container = runningContainer) => async (from: string, {project = from,environment,profile,checkout}: Destination, said: string) => {
    const {text,paths} = filesIn(said);
    // Each project keeps its own files. One that goes to another working tree is kept there too, under the same name.
    const files = paths.map(p => keptFile(project,p) ?? family(from).flatMap(id => keptFile(id,p) ?? []).map(found => { markSent(found.path); return copyKept(project,found); })[0]);
    for (const file of files) if (file) markSent(file.path);
    if (!files.some(f => f)) return said;
    if (environment !== "local" && environment !== "docker") throw new ServerError("unsupported","이 실행 환경에는 파일을 전달할 수 없습니다. 프로젝트 폴더에 넣고 @로 부르세요.");
    if (environment === "local") return withFiles(text,paths.map((p,i) => files[i]?.path ?? p));
    const root = projects.resolve(project,checkout).checkout.path, there = await container(root,root,profile === "default" ? undefined : profile);
    const moved: string[] = [];
    for (const [i,file] of files.entries()) moved.push(file ? await copyIntoContainer(there,file.own,file.name,readFileSync(file.path)) : paths[i]);
    return withFiles(text,moved);
};
export type Handover = ReturnType<typeof createHandover>;

/** Keeps a file of the user. Whoever sends the words with it knows where they go, see `createHandover`. */
export const attachedFile = (projects: Pick<Projects,"resolve">) => (project: string, name: string, bytes: Buffer) => {
    try {
        projects.resolve(project);
        return Promise.resolve({status:200,body:{path:keepFile(project,name,bytes,true).path}});
    } catch (error) { return Promise.resolve(failed(error,{action:"file",changes:true})); }
};
