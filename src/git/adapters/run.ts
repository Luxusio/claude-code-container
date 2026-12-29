import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { devNull } from "node:os";
import { join, resolve } from "node:path";
import { foreseen } from "../../failure/adapters/incidents.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome } from "../domain/model.js";
import { names, slashes, within } from "./files.js";
import { freeze, type Seen } from "./frozen.js";
import { closed, type Stray } from "./links.js";
import { change, ruleOf, type Args, type WriteOptions } from "./process.js";
import { unstarted, type Place } from "./question.js";

export { redact, type WriteOptions, type Written } from "./process.js";
export { maybe, read, text, type Place, type ReadOptions, type Result } from "./question.js";

/** How far a change is that Git needs long for. */
type Tell = (done: number, total: number) => void;
const changes = new AsyncLocalStorage<{begun: boolean; skipped: Set<string>; tell?: Tell}>();
/** They say that the repository could not be read, and nothing about a change that ran before. */
const unread = new Set(["git-slow","git-failed","git-missing","not-readable","too-large"]);
/** Runs a change with the questions that belong to it. If one after the change gets no answer, the outcome is unknown and not a refusal. */
export async function changing(work: () => Promise<Outcome>, tell?: Tell): Promise<Outcome> {
    const state = {begun:false,skipped:new Set<string>(),tell};
    try {
        const outcome = await changes.run(state,work), {skipped} = state;
        // The page knows this one as a whole.
        if (outcome.note === "answer-lost") return outcome;
        const note = [outcome.note,skipped.size ? "그 사이 훅이나 훅 옆의 파일이 바뀌어서 이 훅은 실행하지 않았습니다. 바뀐 내용을 허용하면 다음부터 실행됩니다: " + names([...skipped]) : ""].filter(Boolean).join(" ");
        return note ? {...outcome,note} : outcome;
    }
    catch (error) {
        const failure = error instanceof ServerError || state.begun ? undefined : foreseen(error);
        // Only a preparation in files of its own has failed.
        if (failure?.code === "disk") throw new ServerError("disk","디스크에 쓰지 못해 시작하지 않았습니다. 바뀐 것은 없습니다. 남은 공간과 폴더 권한을 확인한 뒤 다시 시도하세요.",undefined,{cause:error});
        const unknown = state.begun && error instanceof ServerError && unread.has(error.code);
        if (!unknown) throw error;
        throw new ServerError("unconfirmed","변경을 실행한 뒤 Git이 저장소를 읽지 못했습니다. 이미 적용됐을 수 있으니 현재 상태를 확인하세요.",undefined,{cause:error});
    }
}

/** Tells how many of `total` files are done, by the lines that Git prints for each of them. */
export function counting(total: number): Pick<WriteOptions,"heard"> {
    const tell = changes.getStore()?.tell;
    let done = 0;
    return tell ? {heard(words) { tell(Math.min(total,done += words.match(/^(?:add|remove) '/gm)?.length ?? 0),total); }} : {};
}
/** Tells how many files are written, as `--progress` says it: `Updating files:  45% (6829/15177)`. */
export function updating(): Pick<WriteOptions,"heard"> {
    const tell = changes.getStore()?.tell;
    return tell ? {heard(words) {
        const last = [...words.matchAll(/Updating files: +\d+% \((\d+)\/(\d+)\)/g)].at(-1);
        if (last) tell(Number(last[1]),Number(last[2]));
    }} : {};
}

/** What a change needs to know of a repository, all from one moment. */
export interface Source extends Place, Seen {}
declare const asked: unique symbol;
/** The user has allowed every command that this repository names, and every hook in it. */
export type Trusted<P extends Source = Source> = P & {readonly [asked]: true};
/** Begins to keep what changes in a folder. It records nothing yet. */
export const initialize = (cwd: string) => change(cwd,["init","--quiet"]).catch(unstarted);
type Writing = Args<"change" | "note">;
export const strayText = ({path,to}: Stray) => to === undefined
    ? "이 저장소의 .git 안에 Git이 안전하게 쓸 수 없는 항목이 있습니다. 바꾼 것은 없습니다. 지우거나 실제 파일로 바꾼 뒤 다시 시도하세요: " + path
    : "이 저장소의 .git 안에 있는 링크 때문에 Git이 저장소 밖의 파일을 바꾸게 됩니다. 바꾼 것은 없습니다. "
        + "Git 패널에서 다시 실행하면 링크를 확인하고 허용할 수 있습니다: " + path + " → " + to;
/** What `git merge` says of an index that it could not write. */
export const unableToWrite = /^error: Unable to write index\.$/m;
/** The outcome of the change that runs now names the hooks that were left out. */
export const finish = (frozen: {done(): string[]}) => frozen.done().forEach(name => changes.getStore()?.skipped.add(name));
/** Git names the file, but `git stash` stops at the index without a word, and `git merge` does not say why it could not write it.
 *  A hook can print the same about a file of its own, such as `yarn.lock`. Only one of this repository is told to be in the way. */
function lockOf({gitDir,commonDir}: Source, output: string, place?: string) {
    const named = [...output.matchAll(/Unable to create '(.+\.lock)': File exists/g)]
        // To Git the private folder was the shared one.
        .map(([,path]) => resolve(place === undefined ? path : path.replace(slashes(place) + "/",() => slashes(commonDir) + "/")))
        .filter(path => within(gitDir,path) || within(commonDir,path));
    return [...named,...(!output || unableToWrite.test(output) ? [join(gitDir,"index.lock")] : [])].find(path => existsSync(path));
}
async function begin(source: Source, args: Writing, options: WriteOptions, hooks: boolean) {
    const {cwd,commonDir} = source, state = changes.getStore(), isNote = ruleOf(args).kind === "note";
    // A note is for the real settings and starts nothing.
    const frozen = isNote ? undefined : freeze(source,args,hooks);
    try {
        const look = closed(source,stray => new ServerError("not-permitted",strayText(stray),{path:stray.path}));
        if (state) state.begun = true;
        const written = await change(cwd,args,{...options,closed:look,started:frozen?.started,env:{...(frozen?.env ?? {GIT_DIR:source.gitDir,GIT_COMMON_DIR:commonDir}),...options.env},
            config:[...(frozen ? [] : ["core.hooksPath=" + devNull]),...(options.config ?? [])]});
        const lock = written.code === 0 ? undefined : lockOf(source,written.output,frozen?.place);
        return {...written,...(frozen ? {output:frozen.said(written.output)} : {}),...(lock ? {lock} : {})};
    } finally {
        if (frozen) finish(frozen);
    }
}
/** A change with what the user has allowed, as it was when the repository was opened. */
export const write = (repo: Trusted, args: Writing, options: WriteOptions = {}) => begin(repo,args,options,true);
/** A change without the commands that are not allowed, and without any hook. */
export const writeWithout = (repo: Source, args: Writing, options: WriteOptions = {}) => begin(repo,args,options,false);
