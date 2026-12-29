import { dirname } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import { ask, missing, ruleOf, type Args, type Question } from "./process.js";

export interface Result { code: number | null; out: Buffer; /** What Git said, without logins. For the user only. */ err: string; truncated: boolean }
export interface ReadOptions extends Pick<Question,"input" | "config" | "limit" | "timeout" | "env" | "onData" | "signal"> { codes?: number[] }
/** A folder, and how Git reads it without the commands that the user has not allowed. */
export interface Place { cwd: string; view: NodeJS.ProcessEnv }
/** In a folder that nobody has checked, only a command that starts no program. */
type Asking = [place: Place, args: Args<"safe" | "question">, options?: ReadOptions] | [place: {cwd: string}, args: Args<"safe">, options?: ReadOptions];

/** Without Git nothing works here, and the user can help that. */
export function unstarted(error: unknown): never {
    throw missing(error) ? new ServerError("git-missing","이 컴퓨터에 Git이 없습니다. git-scm.com에서 Git을 설치한 뒤 다시 시도하세요.") : error;
}

/** A question. Writes nothing in the repository, contacts nobody, and has limited output and time. */
export async function read(...[place,args,{codes = [0],env,config = [],...options} = {}]: Asking): Promise<Result> {
    const {cwd} = place, seen = "view" in place && !ruleOf(args).real ? place.view : undefined;
    const {code,out,err,stopped} = await ask(args,
        {...options,cwd,config:["core.quotePath=false",...config],env:{GIT_LITERAL_PATHSPECS:"1",GIT_CEILING_DIRECTORIES:dirname(cwd),...seen,...env}})
        .catch(unstarted);
    if (stopped === "time") throw new ServerError("git-slow","Git 응답이 너무 늦습니다. 다시 시도하세요.");
    if (stopped === "cancelled") throw new ServerError("cancelled","취소했습니다. 바뀐 것은 없습니다.");
    const truncated = stopped === "size";
    if (!truncated && !codes.includes(code ?? -1)) throw new ServerError("git-failed","Git이 저장소를 읽지 못했습니다.",err.trim() ? {output:err.trim()} : undefined);
    return {code,out,err,truncated};
}
export const text = async (...asking: Asking) => (await read(...asking)).out.toString("utf8");
/** Undefined only if Git says with exit code 1 that there is no such thing. With 128 it could not look, which proves nothing. */
export async function maybe(...[place,args,options]: Asking) {
    const {code,out} = await read(...[place,args,{...options,codes:[0,1]}] as Asking);
    return code === 0 ? out.toString("utf8").trimEnd() : undefined;
}
