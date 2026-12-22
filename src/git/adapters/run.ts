import { AsyncLocalStorage } from "node:async_hooks";
import { dirname } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import { ask, change, missing, ruleOf, type Args, type Question, type WriteOptions } from "./process.js";

export { redact, type WriteOptions, type Written } from "./process.js";

const changes = new AsyncLocalStorage<{begun: boolean}>();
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
export interface ReadOptions extends Pick<Question,"input" | "config" | "limit" | "timeout" | "env" | "onData"> { codes?: number[] }
/** A folder, and how Git reads it without the commands that the user has not allowed. */
export interface Place { cwd: string; view: NodeJS.ProcessEnv }
declare const asked: unique symbol;
/** The user has allowed every command that this repository names. */
export type Trusted<P extends Place = Place> = P & {readonly [asked]: true};
/** In a folder that nobody has checked, only a command that starts no program. */
type Asking = [place: Place, args: Args<"safe" | "question">, options?: ReadOptions] | [place: {cwd: string}, args: Args<"safe">, options?: ReadOptions];

/** A question. Writes nothing in the repository, contacts nobody, and has limited output and time. */
export async function read(...[place,args,{codes = [0],env,config = [],...options} = {}]: Asking): Promise<Result> {
    const {cwd} = place, seen = "view" in place && !ruleOf(args).real ? place.view : undefined;
    const {code,out,stopped} = await ask(args,
        {...options,cwd,config:["core.quotePath=false",...config],env:{GIT_LITERAL_PATHSPECS:"1",GIT_CEILING_DIRECTORIES:dirname(cwd),...seen,...env}})
        .catch(error => { throw missing(error) ? new ServerError("git-missing","Git을 설치한 뒤 CCC를 다시 시작하세요.") : error; });
    if (stopped === "time") throw new ServerError("git-slow","Git 응답이 너무 늦습니다. 다시 시도하세요.");
    const truncated = stopped === "size";
    if (!truncated && !codes.includes(code ?? -1)) throw new ServerError("git-failed","Git이 저장소를 읽지 못했습니다.");
    return {code,out,truncated};
}
export const text = async (...asking: Asking) => (await read(...asking)).out.toString("utf8");
/** Undefined only if Git says with exit code 1 that there is no such thing. With 128 it could not look, which proves nothing. */
export async function maybe(...[place,args,options]: Asking) {
    const {code,out} = await read(...[place,args,{...options,codes:[0,1]}] as Asking);
    return code === 0 ? out.toString("utf8").trimEnd() : undefined;
}
function begin(...asked: Parameters<typeof change>) {
    const state = changes.getStore();
    if (state) state.begun = true;
    return change(...asked);
}
type Writing = Args<"change" | "note">;
/** A change runs with the real settings, so the user must have allowed what they name. */
export const write = ({cwd}: Trusted, args: Writing, options?: WriteOptions) => begin(cwd,args,options);
/** A change without the commands that are not allowed. */
export const writeWithout = ({cwd,view}: Place, args: Writing) => begin(cwd,args,{env:view});
