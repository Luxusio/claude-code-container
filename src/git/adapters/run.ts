import { AsyncLocalStorage } from "node:async_hooks";
import { devNull } from "node:os";
import { dirname } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome } from "../domain/model.js";
import { names } from "./files.js";
import { freeze, type Seen } from "./frozen.js";
import { closed, type Stray } from "./links.js";
import { ask, change, missing, ruleOf, type Args, type Question, type WriteOptions } from "./process.js";

export { redact, type WriteOptions, type Written } from "./process.js";

const changes = new AsyncLocalStorage<{begun: boolean; late: Set<string>; left: Set<string>; stayed: Set<string>}>();
/** They say that the repository could not be read, and nothing about a change that ran before. */
const unread = new Set(["git-slow","git-failed","git-missing","not-readable","too-large"]);
/** Runs a change with the questions that belong to it. If one after the change gets no answer, the outcome is unknown and not a refusal. */
export async function changing(work: () => Promise<Outcome>): Promise<Outcome> {
    const state = {begun:false,late:new Set<string>(),left:new Set<string>(),stayed:new Set<string>()};
    try {
        const outcome = await changes.run(state,work), {late,left,stayed} = state;
        // The page knows this one as a whole.
        if (outcome.note === "answer-lost") return outcome;
        const note = [outcome.note,late.size ? "훅이 새로 쓴 파일은 Git이 끝난 뒤에 제자리에 놓여서, 방금 만든 커밋에 없을 수 있습니다. 변경 목록을 확인하세요: " + names([...late]) : "",
            left.size ? "훅이 바꾼 것을 그 사이 Git이나 다른 프로그램도 바꿔서, 훅의 내용은 넣지 않았습니다: " + names([...left]) : "",
            stayed.size ? "훅이 새로 만든 폴더에 전부터 있던 파일은 지우지 않아서, 방금 만든 커밋에 함께 들어갔을 수 있습니다. Push하기 전에 커밋의 파일을 확인하고, 필요 없는 파일은 직접 지우세요: " + names([...stayed]) : ""].filter(Boolean).join(" ");
        return note ? {...outcome,note} : outcome;
    }
    catch (error) {
        const unknown = state.begun && error instanceof ServerError && unread.has(error.code);
        if (!unknown) throw error;
        throw new ServerError("unconfirmed","변경을 실행한 뒤 Git이 저장소를 읽지 못했습니다. 이미 적용됐을 수 있으니 현재 상태를 확인하세요.",undefined,{cause:error});
    }
}

export interface Result { code: number | null; out: Buffer; /** What Git said, without logins. For the user only. */ err: string; truncated: boolean }
export interface ReadOptions extends Pick<Question,"input" | "config" | "limit" | "timeout" | "env" | "onData"> { codes?: number[] }
/** A folder, and how Git reads it without the commands that the user has not allowed. */
export interface Place { cwd: string; view: NodeJS.ProcessEnv }
/** What a change needs to know of a repository, all from one moment. */
export interface Source extends Place, Seen {}
declare const asked: unique symbol;
/** The user has allowed every command that this repository names, and every hook in it. */
export type Trusted<P extends Source = Source> = P & {readonly [asked]: true};
/** In a folder that nobody has checked, only a command that starts no program. */
type Asking = [place: Place, args: Args<"safe" | "question">, options?: ReadOptions] | [place: {cwd: string}, args: Args<"safe">, options?: ReadOptions];

/** Without Git nothing works here, and the user can help that. */
function unstarted(error: unknown): never {
    throw missing(error) ? new ServerError("git-missing","이 컴퓨터에 Git이 없습니다. git-scm.com에서 Git을 설치한 뒤 다시 시도하세요.") : error;
}
/** Begins to keep what changes in a folder. It records nothing yet. */
export const initialize = (cwd: string) => change(cwd,["init","--quiet"]).catch(unstarted);

/** A question. Writes nothing in the repository, contacts nobody, and has limited output and time. */
export async function read(...[place,args,{codes = [0],env,config = [],...options} = {}]: Asking): Promise<Result> {
    const {cwd} = place, seen = "view" in place && !ruleOf(args).real ? place.view : undefined;
    const {code,out,err,stopped} = await ask(args,
        {...options,cwd,config:["core.quotePath=false",...config],env:{GIT_LITERAL_PATHSPECS:"1",GIT_CEILING_DIRECTORIES:dirname(cwd),...seen,...env}})
        .catch(unstarted);
    if (stopped === "time") throw new ServerError("git-slow","Git 응답이 너무 늦습니다. 다시 시도하세요.");
    const truncated = stopped === "size";
    if (!truncated && !codes.includes(code ?? -1)) throw new ServerError("git-failed","Git이 저장소를 읽지 못했습니다.");
    return {code,out,err,truncated};
}
export const text = async (...asking: Asking) => (await read(...asking)).out.toString("utf8");
/** Undefined only if Git says with exit code 1 that there is no such thing. With 128 it could not look, which proves nothing. */
export async function maybe(...[place,args,options]: Asking) {
    const {code,out} = await read(...[place,args,{...options,codes:[0,1]}] as Asking);
    return code === 0 ? out.toString("utf8").trimEnd() : undefined;
}
type Writing = Args<"change" | "note">;
export const strayText = ({path,to}: Stray) => to === undefined
    ? "이 저장소의 .git 안에 Git이 안전하게 쓸 수 없는 항목이 있습니다. 바꾼 것은 없습니다. 지우거나 실제 파일로 바꾼 뒤 다시 시도하세요: " + path
    : "이 저장소의 .git 안에 있는 링크 때문에 Git이 저장소 밖의 파일을 바꾸게 됩니다. 바꾼 것은 없습니다. "
        + "Git 패널에서 다시 실행하면 링크를 확인하고 허용할 수 있습니다: " + path + " → " + to;
async function begin(source: Source, args: Writing, options: WriteOptions, hooks: boolean) {
    const {cwd,commonDir} = source, state = changes.getStore(), isNote = ruleOf(args).kind === "note";
    // A note is for the real settings and starts nothing.
    const frozen = isNote ? undefined : freeze(source,args,hooks);
    try {
        const look = closed(source,stray => new ServerError("not-permitted",strayText(stray),{path:stray.path}));
        if (state) state.begun = true;
        const written = await change(cwd,args,{...options,closed:look,started:frozen?.started,env:{...(frozen?.env ?? {GIT_DIR:source.gitDir,GIT_COMMON_DIR:commonDir}),...options.env},
            config:[...(frozen ? [] : ["core.hooksPath=" + devNull]),...(options.config ?? [])]});
        return frozen ? {...written,output:frozen.said(written.output)} : written;
    } finally {
        const kept = frozen?.done();
        kept?.late.forEach(name => state?.late.add(name));
        kept?.left.forEach(name => state?.left.add(name));
        kept?.stayed.forEach(name => state?.stayed.add(name));
    }
}
/** A change with what the user has allowed, as it was when the repository was opened. */
export const write = (repo: Trusted, args: Writing, options: WriteOptions = {}) => begin(repo,args,options,true);
/** A change without the commands that are not allowed, and without any hook. */
export const writeWithout = (repo: Source, args: Writing, options: WriteOptions = {}) => begin(repo,args,options,false);
