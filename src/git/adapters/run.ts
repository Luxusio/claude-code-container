import { dirname } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import { ask, commandAt, missing, type Question } from "./process.js";

export { change as write, redact, type WriteOptions, type Written } from "./process.js";

export interface Result { code: number | null; out: Buffer; truncated: boolean }
export interface ReadOptions extends Pick<Question,"input" | "limit" | "timeout" | "env" | "onData"> { codes?: number[] }
/** A folder, and how Git reads it without the commands that the user has not allowed. */
export interface Place { cwd: string; view?: NodeJS.ProcessEnv }

/** These start no program, and their answer depends on the real place of the settings. */
const direct = new Set(["config","rev-parse","symbolic-ref","for-each-ref","worktree","remote","var"]);

/** A question. Writes nothing in the repository, contacts nobody, and has limited output and time. */
export async function read({cwd,view}: Place, args: string[], {codes = [0],env,...options}: ReadOptions = {}): Promise<Result> {
    const seen = direct.has(args[commandAt(args)]) ? undefined : view;
    const {code,out,stopped} = await ask(["--literal-pathspecs","-c","core.quotePath=false",...args],
        {...options,cwd,env:{GIT_CEILING_DIRECTORIES:dirname(cwd),...seen,...env}})
        .catch(error => { throw missing(error) ? new ServerError("git-missing","Git을 설치한 뒤 CCC를 다시 시작하세요.") : error; });
    if (stopped === "time") throw new ServerError("git-slow","Git 응답이 너무 늦습니다. 다시 시도하세요.");
    const truncated = stopped === "size";
    if (!truncated && !codes.includes(code ?? -1)) throw new ServerError("git-failed","Git이 저장소를 읽지 못했습니다.");
    return {code,out,truncated};
}
export const text = async (place: Place, args: string[], options?: ReadOptions) => (await read(place,args,options)).out.toString("utf8");
/** Undefined if Git answers with exit code 1 or 128, for example because a name does not exist. */
export async function maybe(place: Place, args: string[], options?: ReadOptions) {
    const {code,out} = await read(place,args,{...options,codes:[0,1,128]});
    return code === 0 ? out.toString("utf8").trimEnd() : undefined;
}
