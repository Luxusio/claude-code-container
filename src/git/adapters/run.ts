import { AsyncLocalStorage } from "node:async_hooks";
import { dirname } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import { ask, change, commandAt, missing, type Question, type WriteOptions } from "./process.js";

export { redact, type WriteOptions, type Written } from "./process.js";

const changes = new AsyncLocalStorage<{begun: boolean}>();
export function write(cwd: string, args: string[], options?: WriteOptions) {
    const state = changes.getStore();
    if (state) state.begun = true;
    return change(cwd,args,options);
}
/** They say that the repository could not be read, and nothing about a change that ran before. */
const unread = new Set(["git-slow","git-failed","git-missing","not-readable","too-large"]);
/** Runs a change with the questions that belong to it. If one after the change gets no answer, the outcome is unknown and not a refusal. */
export async function changing<T>(work: () => Promise<T>): Promise<T> {
    const state = {begun:false};
    try { return await changes.run(state,work); }
    catch (error) {
        const unknown = state.begun && error instanceof ServerError && unread.has(error.code);
        if (!unknown) throw error;
        throw new ServerError("unconfirmed","변경을 실행한 뒤 Git이 저장소를 읽지 못했습니다. 이미 적용됐을 수 있으니 현재 상태를 확인하세요.",undefined,{cause:error});
    }
}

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
