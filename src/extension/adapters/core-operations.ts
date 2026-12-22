import { randomUUID } from "node:crypto";
import type { Operations } from "@ccc/extension-sdk";
import { z } from "zod";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { ExtensionError, operations, type Manifest } from "../domain/index.js";

const project = {project:z.uuid()};
/** An environment or runtime of an extension. */
const contributed = z.string().max(150).regex(/^[a-z][a-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/) as unknown as
    z.ZodType<`${string}/${string}`,`${string}/${string}`>;
const schemas = {
    "projects.list":z.strictObject({}),
    "sessions.list":z.strictObject(project),
    "git.summary":z.strictObject({...project,checkout:z.uuid()}),
    "sessions.start":z.strictObject({...project,checkout:z.uuid().optional(),checkouts:z.array(z.uuid()).max(32).optional(),environment:z.union([z.enum(["local","docker"]),contributed]),
        runtime:z.union([z.enum(["shell","claude","codex","antigravity"]),contributed]),
        profile:z.string().max(64).optional(),parent:z.uuid().optional(),
        /** The session service refuses it where a first input is not possible. */
        prompt:z.string().trim().min(1).max(20000).optional(),requestId:z.uuid()}),
    "notices.raise":z.strictObject({key:z.string().min(1).max(200),kind:z.enum(["completed","failed"]),title:z.string().min(1).max(200),text:z.string().max(4000).optional(),
        project:z.uuid().optional(),session:z.uuid().optional()}),
    "automations.start":z.strictObject({rule:z.string().min(1).max(200),requestId:z.string().min(1).max(200),input:z.unknown().optional()}),
};
type Input = {[K in keyof typeof schemas]: z.infer<typeof schemas[K]>};
/** The published types and the checks here describe the same requests. This does not compile when they differ. */
type Same<A,B> = [A] extends [B] ? [B] extends [A] ? true : false : false;
const documented: {[K in keyof Operations]: Same<z.input<typeof schemas[K]>,Operations[K]["input"]>} = {
    "projects.list":true,"sessions.list":true,"git.summary":true,"sessions.start":true,"notices.raise":true,"automations.start":true,
};
void documented;

/** Names everything that is wrong at once, so that an author does not have to guess one field after the other. */
function wrong(error: z.ZodError): string {
    return error.issues.map(issue => {
        const place = issue.path.join(".") || "입력";
        if (issue.code === "unrecognized_keys") return issue.keys.join(", ") + " (모르는 값)";
        return issue.code === "invalid_value" ? place + " (" + issue.values.join(", ") + ")" : place;
    }).join(", ").slice(0,500);
}
/** The permission and the form of a request. Also what the check for authors can say without a running CCC. */
export function checkRequest(manifest: Manifest, operation: string, input: unknown): {name: keyof Input; data: Input[keyof Input]} {
    const rule = Object.hasOwn(operations,operation) ? operations[operation] : undefined;
    if (!rule) throw new ExtensionError("unknown-operation","CCC가 제공하지 않는 요청입니다: " + operation.slice(0,60));
    if (!manifest.permissions.includes(rule.permission)) throw new ExtensionError("permission-denied",operation + " 요청에는 " + rule.permission + " 권한이 필요합니다.");
    const name = operation as keyof Input, parsed = schemas[name].safeParse(input ?? {});
    if (!parsed.success) throw new ExtensionError("invalid",operation + " 요청의 값을 확인하세요: " + wrong(parsed.error));
    return {name,data:parsed.data};
}

/** Carries out requests of extension code and pages. The permission is checked here, on every call. */
export function coreOperations(context: Pick<FeatureContext,"projects" | "sessions" | "services">) {
    const {projects,sessions,services} = context, client = randomUUID();
    const absent = (): never => { throw new ExtensionError("unavailable","이 기능은 지금 사용할 수 없습니다."); };
    const known = (id: string) => { if (!projects.list(true).some(p => p.id === id)) throw new ExtensionError("not-found","연결된 프로젝트가 아닙니다."); };
    const run: {[K in keyof Input]: (extension: string, input: Input[K]) => Operations[K]["output"] | Promise<Operations[K]["output"]>} = {
        "projects.list":() => projects.list().map(({id,name,checkouts}) => ({id,name,checkouts:checkouts.map(c => ({id:c.id,state:c.state}))})),
        "sessions.list":async (_extension,{project}) => (await sessions.list(project)).sessions.map(s => ({id:s.id,title:s.title,state:s.state,runtime:s.refs.runtime,parent:s.parent})),
        "git.summary":(_extension,{project,checkout}) => services.git?.summary(project,checkout) ?? absent(),
        "sessions.start":async (_extension,{prompt,...input}) => {
            const {id} = await sessions.start({...input,origin:"automation",client,cols:80,rows:24,...(prompt === undefined ? {} : {prompt:{text:prompt,mode:"terminal"}})});
            return {id};
        },
        // Prefixed, so an extension cannot replace or close a notice of something else. As one origin it cannot push the others out either.
        "notices.raise":(extension,{key,...notice}) => {
            const origin = "extension:" + extension;
            return {id:(services.inbox ?? absent()).raise({...notice,key:origin + ":" + key,origin,source:{feature:"extension",id:extension}})};
        },
        "automations.start":(extension,{rule,requestId,input}) => services.automations?.start(rule,"extension:" + extension + ":" + requestId,input) ?? absent(),
    };
    return async (manifest: Manifest, operation: string, input: unknown): Promise<unknown> => {
        const {name,data} = checkRequest(manifest,operation,input);
        if ("project" in data && data.project) known(data.project);
        const value = await (run[name] as (extension: string, input: unknown) => unknown)(manifest.id,data);
        return value ?? null;
    };
}
