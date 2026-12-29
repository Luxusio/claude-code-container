import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, lstat, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isMountMarker } from "../../mount-marker.js";
import { insteadOfGit } from "../../process/adapters/git-places.js";
import { realPathAsync } from "../../real-path.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FileChange, Followed, Layer, Operation, OperationKind, Row, Status } from "../domain/model.js";
import { rowLimit } from "../domain/limits.js";
import { conflicted, parseRaw, parseStatus2, parseTodo, type Entry } from "../domain/porcelain.js";
import { surviving } from "./lock.js";
import { clear, digest, fileState, isOwnDirectory, text as fileText } from "./files.js";
import { maybe, read, text, type Source, type Trusted } from "./run.js";
import { commandsOf, hooksOf } from "./hooks.js";
import { unaskedPlace } from "./links.js";
import { commandsId, commandsIn, lastValue, notAllowed, settingsOf, submoduleCommands, submoduleNames, trust, viewOf, type Setting } from "./settings.js";

export { digest, fileState } from "./files.js";

export interface Repository extends Source { name: string; common: string;
    /** Hooks that the user has not allowed yet. */
    refusedHooks: Setting[];
    /** A Git directory elsewhere that the user has not allowed for this folder. */
    refusedPlace: Setting[]; untrusted?: Status["untrusted"] }
export interface Item extends Row { entry: Entry }
export type Unseen = Omit<Item,"seen">;
export interface Snapshot extends Omit<Status,"changes"> {
    changes: Item[];
    /** Every change, also those beyond the limit of the list. */
    all: Unseen[];
    /** Those among `unlisted` that are new files. */
    unlistedNew: number;
}

const rowId = (layer: Layer, path: string) => digest(layer,path);

/** The only way to a repository that can be changed. */
export const trusted = (repo: Repository): repo is Trusted<Repository> => !repo.untrusted;
export function allow(repo: Repository, id: string) {
    if (repo.untrusted?.id !== id) throw new ServerError("changed","저장소 설정이 바뀌었습니다. 명령을 다시 확인하세요.");
    trust(repo.commonDir,[...repo.refusedPlace,...repo.refused,...repo.refusedHooks]);
}

/** Tools such as husky put the same few lines behind every name. */
export function shownHooks(hooks: Setting[]) {
    const beside = "hooks//", isBeside = ([key]: Setting) => key.startsWith(beside);
    const list = (title: string, some: Setting[], from: number) => {
        const same = new Map<string,string[]>();
        for (const [key,value] of some) same.set(value,[...same.get(value) ?? [],clear(key.slice(from))]);
        return [...same].map(([value,names]) => title + " " + names.join(", ") + ":\n" + value);
    };
    return [...list("훅",hooks.filter(hook => !isBeside(hook)),"hooks/".length),...list("훅이 쓰는 파일",hooks.filter(isBeside),beside.length)];
}
/** The nearest folder further up that has a repository, which then has this folder as well. */
export async function repositoryAbove(folder: string): Promise<string | undefined> {
    for (let at = dirname(await realPathAsync(folder)); ; at = dirname(at)) {
        if (await lstat(join(at,".git")).then(m => m.isFile() || m.isDirectory(),() => false)) return at;
        if (at === dirname(at)) return undefined;
    }
}
export const noRepository = (inside?: string) => new ServerError("not-a-repository","이 폴더는 Git 저장소의 최상위 폴더가 아닙니다.",inside ? {inside} : undefined);
/** The folder itself must be the top of a working copy. A repository further up is not used silently. */
export async function openRepository(folder: string): Promise<Repository> {
    const cwd = await realPathAsync(folder), marker = await lstat(join(cwd,".git")).catch((error: NodeJS.ErrnoException) => {
        // Nobody knows whether it has a repository, so none is offered.
        if (["EACCES","EPERM"].includes(error.code ?? "")) throw new ServerError("not-readable","이 폴더를 읽을 수 없습니다. 시스템 설정에서 접근 권한을 확인하세요.");
        return undefined;
    });
    if (!marker?.isFile() && !marker?.isDirectory()) throw noRepository(await repositoryAbove(cwd));
    const away = insteadOfGit(cwd,{GIT_CEILING_DIRECTORIES:dirname(cwd)})?.away;
    if (away) throw new ServerError("not-readable","이 저장소의 Git 파일이 다른 컴퓨터의 폴더를 가리켜서 열지 않았습니다. 터미널에서 이 항목을 고치거나 지운 뒤 다시 여세요: " + clear(away));
    const [paths,settings] = await Promise.all([
        read({cwd},["rev-parse","--path-format=absolute","--git-dir","--git-common-dir"],{codes:[0,128]}),
        settingsOf(cwd),
    ]);
    const [directory,commonDir] = paths.out.toString("utf8").trimEnd().split("\n");
    if (!commonDir || !settings) throw new ServerError("not-readable","Git이 이 폴더를 사용할 수 없습니다. 폴더 소유자와 .git 항목을 확인하세요.");
    const [gitDir,real,submodules] = await Promise.all([realPathAsync(directory),realPathAsync(commonDir),submoduleNames(cwd)]), common = digest(real);
    if (!isOwnDirectory(gitDir,real)) throw new ServerError("not-readable","이 저장소의 .git 폴더가 다른 저장소를 가리킵니다. 그 안의 commondir 파일을 지운 뒤 다시 여세요: " + join(gitDir,"commondir"));
    const refused = notAllowed(real,[...commandsIn(settings),...await submoduleCommands(cwd,gitDir)]);
    const hooks = hooksOf(settings,cwd,real), refusedHooks = notAllowed(real,commandsOf(hooks)), refusedPlace = unaskedPlace(cwd,gitDir,real), asks = [...refusedPlace,...refused,...refusedHooks];
    return {cwd,gitDir,commonDir:real,name:basename(cwd),common,settings,hooks,submodules,refused,refusedHooks,refusedPlace,view:viewOf({directory:gitDir,common:real},cwd,settings.own,refused),
        ...(asks.length ? {untrusted:{id:commandsId(asks),commands:[...refusedPlace.map(([,shown]) => "다른 곳의 저장소 " + shown),...refused.map(([key,value]) => key + " = " + value),...shownHooks(refusedHooks)]}} : {})};
}

const indexes = new Map<string,{state: string; hash: string}>();
/** Hash of what is staged. Refreshed file times inside the index do not change it. */
export async function indexHash(repo: Repository, env?: NodeJS.ProcessEnv) {
    const state = env ? "" : await fileState(repo.gitDir,"index");
    const known = indexes.get(repo.gitDir);
    if (!env && known?.state === state) return known.hash;
    const hash = createHash("sha256");
    const {truncated} = await read(repo,["ls-files","-s","-z"],{env,limit:1024 * 1024 * 1024,timeout:60000,onData:chunk => hash.update(chunk)});
    if (truncated) throw new ServerError("too-large","저장소가 너무 커서 이 화면에서 다룰 수 없습니다.");
    const value = hash.digest("hex").slice(0,40);
    if (!env) indexes.set(repo.gitDir,{state,hash:value});
    return value;
}

const line = async (path: string) => { try { return (await readFile(path,"utf8")).trim(); } catch { return undefined; } };
/**
 * A cherry-pick or revert of several commits. `todo` starts with the commit of the last stop, and Git goes on after it,
 * whether it was applied or not. `moved`: somebody committed since that stop, so an abort leaves HEAD where it is.
 */
export async function series(repo: Repository) {
    const [todo,head,safe] = await Promise.all(["todo","head","abort-safety"].map(name => line(join(repo.gitDir,"sequencer",name))));
    const left = todo === undefined ? undefined : parseTodo(todo);
    return left && {...left,
        began:head && await commitOf(repo,head),safe,moved:safe !== await maybe(repo,["rev-parse","--verify","--quiet","HEAD"])};
}
export type Series = NonNullable<Awaited<ReturnType<typeof series>>>;
/** Options of the series that applying one of its commits again has to repeat. Undefined: some that are not repeated here. */
export async function repeated(repo: Repository) {
    const file = join(repo.gitDir,"sequencer","opts"), options: string[] = [];
    const raw = existsSync(file) ? await text(repo,["config","--list","-z","--file",file]) : "";
    for (const entry of raw.split("\0").filter(Boolean)) {
        const [key,value = ""] = entry.split("\n");
        // Git also stores this one, without a key, if the user signs every commit.
        if (key === "options.gpg-sign") options.push("-S" + value);
        else if (key === "options.edit") options.push(value === "false" ? "--no-edit" : "--edit");
        else return undefined;
    }
    return options;
}
const ownRecord = (repo: Repository) => join(repo.gitDir,"sequencer","ccc-settled");
/** Notes that this commit of the panel settled the conflict of `sha`. Git deletes the note together with its list of the series. */
export async function noteSettled(repo: Repository, commit: string, sha: string) {
    if (existsSync(join(repo.gitDir,"sequencer"))) await appendFile(ownRecord(repo),commit + " " + sha + "\n");
}
/** Changes of single commits as Git compares them, without line numbers. A merge counts against its first parent, as with `-m 1`. */
async function patchIds(repo: Repository, shas: string[]) {
    const {out,truncated} = await read(repo,["diff-tree","--stdin","--patch","--diff-merges=first-parent","--no-ext-diff","--no-textconv"],{input:shas.join("\n") + "\n",limit:64 * 1024 * 1024});
    const ids = truncated ? "" : await text(repo,["patch-id","--stable"],{input:out});
    return new Map(ids.split("\n").filter(Boolean).map(entry => entry.split(" ").reverse() as [string,string]));
}
/**
 * Between two commits Git does not record whether the first one of the list was applied. Another program may have done
 * that, or committed something else. So this looks for its traces in the new commits, and says if they do not settle it.
 */
async function handled(repo: Repository, {kind,began,safe,moved}: Series, sha: string): Promise<"yes" | "no" | "unknown"> {
    // A branch without a commit has nothing of the series.
    if (!await maybe(repo,["rev-parse","--verify","--quiet","HEAD"])) return "no";
    if (moved && safe && !await commitOf(repo,safe)) return "unknown";
    const from = moved && safe || began;
    const format = "--format=%H%n%an%n%ae%n%at%n%s%n%B", range = ["HEAD",...(from ? ["--not",from] : []),"--"];
    const [raw,settled] = await Promise.all([
        text(repo,["log","-z","--no-show-signature","--max-count=500",format,...range],{limit:32 * 1024 * 1024}),
        line(ownRecord(repo)),
    ]);
    const made = raw.split("\0").filter(Boolean).map(entry => { const [id,name,email,at,subject,...body] = entry.split("\n"); return {id,author:[name,email,at].join("\n"),subject,body:body.join("\n")}; });
    // Commits of the panel, with the commit whose conflict they settled.
    const marked = new Map(settled?.split("\n").map(entry => entry.split(" ") as [string,string]));
    const named = kind === "revert" ? "This reverts commit " + sha : "(cherry picked from commit " + sha + ")";
    if (made.some(commit => marked.get(commit.id) === sha || commit.body.includes(named))) return "yes";
    // Somebody committed since the stop, and may have done it in another way.
    const otherwise = moved ? "unknown" : "no";
    if (kind === "revert") return otherwise;
    const source = (await text(repo,["log","-z","--no-show-signature","--max-count=100","--format=%H%n%an%n%ae%n%at%n%s",sha,"--"])).split("\0");
    const [wanted,...earlier] = source.map(entry => {
        const [id,name,email,at,subject] = entry.split("\n");
        return {id,author:[name,email,at].join("\n"),subject};
    });
    // A cherry-pick keeps the author and the time. Commits of a script share their second, so only the same change proves
    // that it is this one, and only if it cannot be the copy of one before it in the source that made that change too.
    const like = made.filter(commit => commit.author === wanted.author && !marked.has(commit.id));
    if (!like.length) return otherwise;
    const twins = earlier.filter(commit => commit.author === wanted.author);
    const ids = await patchIds(repo,[sha,...like.map(commit => commit.id),...twins.map(commit => commit.id)]), change = ids.get(sha);
    const has = (commit: {id: string}) => change !== undefined && ids.get(commit.id) === change;
    const proves = (commit: {id: string; subject: string}) => has(commit)
        && !twins.some(twin => has(twin) && (twin.subject === commit.subject || commit.subject !== wanted.subject));
    if (like.some(proves)) return "yes";
    const copyOfEarlier = ({subject}: {subject: string}) => subject !== wanted.subject && twins.some(twin => twin.subject === subject);
    return like.every(copyOfEarlier) ? otherwise : "unknown";
}
/** The next commit of a series between two of them. */
export async function upcoming(repo: Repository, queue: Series) {
    const first = await commitOf(repo,queue.todo[0]), done = first ? await handled(repo,queue,first) : "unknown", at = done === "yes" ? 1 : 0;
    return {at,first,next:at ? queue.todo[1] && await commitOf(repo,queue.todo[1]) : first,unsure:done === "unknown"};
}
/** What Git itself has recorded as unfinished. Nothing about it is kept in this server. */
export async function operation(repo: Repository, branch: string): Promise<Operation | undefined> {
    const at = (name: string) => join(repo.gitDir,name);
    const commit = async (sha?: string) => {
        if (!sha || !/^[0-9a-f]{40,64}$/.test(sha)) return undefined;
        if (!await commitOf(repo,sha)) return undefined;
        return {sha,subject:(await text(repo,["log","-1","--no-show-signature","--format=%s",sha,"--"])).trimEnd()};
    };
    const short = (ref?: string) => ref?.replace(/^refs\/heads\//,"");
    if (existsSync(at("rebase-merge"))) {
        const file = (name: string) => line(join(at("rebase-merge"),name));
        const [head,onto,original,step,steps,stopped] = await Promise.all(["head-name","onto","orig-head","msgnum","end","stopped-sha"].map(file));
        return {kind:"rebase",branch:short(head),other:onto,original,step:Number(step) || undefined,steps:Number(steps) || undefined,current:await commit(stopped ?? await line(at("REBASE_HEAD")))};
    }
    if (existsSync(at("rebase-apply"))) {
        const file = (name: string) => line(join(at("rebase-apply"),name));
        const [head,onto,original,step,steps,current] = await Promise.all(["head-name","onto","orig-head","next","last","original-commit"].map(file));
        return {kind:existsSync(join(at("rebase-apply"),"applying")) ? "am" : "rebase",branch:short(head) ?? branch,other:onto,original,step:Number(step) || undefined,steps:Number(steps) || undefined,current:await commit(current)};
    }
    for (const [name,kind] of [["MERGE_HEAD","merge"],["CHERRY_PICK_HEAD","cherry-pick"],["REVERT_HEAD","revert"]] as [string,OperationKind][]) {
        const sha = (await line(at(name)))?.split("\n")[0];
        if (sha) return {kind,branch,other:sha,current:await commit(sha)};
    }
    // Between two commits only the list of the series is left, after a commit by hand or when the next one could not begin.
    const left = await series(repo);
    if (!left) return undefined;
    const {next,unsure} = await upcoming(repo,left);
    return {kind:left.kind,branch,waiting:true,...(unsure ? {unsure} : {}),...(next ? {other:next,current:await commit(next)} : {})};
}

/** Whether somebody went back from this commit on purpose: the folder had it, and the repository recorded it already when the folder left it. */
async function isTakenBack(repo: Repository, place: {cwd: string}, path: string, recorded: string) {
    if (await maybe(place,["merge-base","--fork-point","HEAD",recorded]) !== recorded) return false;
    const moves = fileText(await text(place,["rev-parse","--path-format=absolute","--git-path","logs/HEAD"]).then(name => name.trimEnd()),16 * 1024 * 1024);
    const time = /> (\d+) [+-]\d{4}(\t.*)?$/.exec(moves.trimEnd())?.[1];
    return time !== undefined && await maybe(repo,["rev-parse","--verify","--quiet",`HEAD@{${time}}:${path}`]) === recorded;
}
/** A folder with a commit of its own, or one that was taken back on purpose, is work of the user. */
async function isBehind(repo: Repository, {path,entry}: Unseen) {
    const place = {cwd:join(repo.cwd,path)}, recorded = entry.hashes[1], here = await maybe(place,["rev-parse","--verify","--quiet","HEAD"]);
    if (!here) return false;
    const {code} = await read(place,["merge-base","--is-ancestor",here,recorded],{codes:[0,1,128]});
    // The folder does not have the recorded commit yet, so only the history of the repository tells whose commit it is at. That can be the one of another branch.
    if (code === 128) return await text(repo,["log","--max-count=1","--format=%H","--ignore-submodules=dirty","--find-object=" + here,"--branches","HEAD","--",path],{timeout:5000}) !== "";
    return code === 0 && !await isTakenBack(repo,place,path,recorded);
}
const submodulesLooked = 50;
/** The submodules among these that wait for `git submodule update`, as after every Pull of an update. */
async function waitingSubmodules(repo: Repository, rows: Unseen[]) {
    const found = rows.filter(row => row.submodule && row.layer === "unstaged" && row.code === "M").slice(0,submodulesLooked);
    const behind = await Promise.all(found.map(row => isBehind(repo,row).catch(() => false)));
    return new Set(found.filter((_,i) => behind[i]).map(row => row.id));
}
/** Where the user has told Git to send a branch. An address in place of a name is nothing that the panel can show. */
export function pushRemote(repo: Repository, branch: string, names: string[]) {
    const name = pushName(repo,branch);
    return name !== undefined && names.includes(name) ? name : undefined;
}
const pushName = ({settings}: Repository, branch: string) => lastValue(settings,"branch." + branch + ".pushremote") ?? lastValue(settings,"remote.pushdefault");
export const remoteNames = async (repo: Repository) => (await text(repo,["remote"])).split("\n").filter(Boolean);

/** Adds what identifies the present content of each row. */
export const identify = (repo: Repository, rows: Unseen[]) => Promise.all(rows.map(async (row): Promise<Item> => {
    const {modes,hashes} = row.entry, file = row.layer === "staged" ? "" : await fileState(repo.cwd,row.path);
    const sides = row.layer === "staged" ? [modes[0],modes[1],...hashes] : row.layer === "unstaged" ? [modes[1],hashes[1]] : [...modes.slice(0,3),...hashes];
    return {...row,seen:digest(row.code,row.from ?? "",...sides,file)};
}));
/** Everything a commit would contain now, read from the index itself. `id` and `seen` are those of the staged rows. */
export async function staged(repo: Repository, head: string): Promise<FileChange[]> {
    const {out,truncated} = await read(repo,["diff","--cached","--raw","-z","--no-abbrev","--find-renames","--no-ext-diff","--no-relative","--ignore-submodules=dirty",...(head ? [head] : []),"--"],{limit:256 * 1024 * 1024,timeout:60000});
    if (truncated) throw new ServerError("too-large","저장소가 너무 커서 이 화면에서 다룰 수 없습니다.");
    return parseRaw(out.toString("utf8")).map(({code,path,from,modes,hashes}) => ({id:rowId("staged",path),seen:digest(code,from ?? "",...modes,...hashes,""),path,code,...(from ? {from} : {})}));
}

/** The mark that the user wants the work of a branch to go to one of another name. It is among the settings of the branch, so Git
 *  renames and deletes it with the branch, and it only counts for what the branch followed then. */
export const meantFor = (branch: string, {remote,merge}: Followed): [key: string, value: string] => ["branch." + branch + ".cccpush",remote + " " + merge];
/** What a branch follows, as its own settings say. */
export function followedBy({settings}: Repository, branch: string): Followed | undefined {
    const [remote,merge] = ["remote","merge"].map(key => lastValue(settings,"branch." + branch + "." + key));
    return remote && merge ? {remote,merge} : undefined;
}
function isMeant(repo: Repository, branch: string) {
    const followed = followedBy(repo,branch);
    if (!followed) return false;
    const [key,value] = meantFor(branch,followed);
    return lastValue(repo.settings,key) === value;
}
/** `again`: how often it may begin anew when the repository changes while it looks. */
export async function snapshot(repo: Repository, again = 3): Promise<Snapshot> {
    const look = (renames: string) => read(repo,["status","--porcelain=v2","-z","--branch",renames,"--untracked-files=all","--ignore-submodules=dirty"],{limit:32 * 1024 * 1024});
    const [first,refs,config,index] = await Promise.all([
        look("--find-renames"),
        read(repo,["for-each-ref","--format=%(refname) %(objectname)"],{limit:32 * 1024 * 1024}),
        fileState(repo.commonDir,"config"), // a new remote has no refs yet
        indexHash(repo),
    ]);
    // Git takes a deleted file for the source of a similar one with a conflict, and then does not list it at all.
    const parse = ({out,truncated}: typeof first) => parseStatus2(out.toString("utf8"),truncated), found = parse(first);
    const plain = found.entries.some(entry => conflicted(entry.code)) ? await look("--no-renames") : undefined;
    // Without renames the list is longer. If it is cut, the conflicts can be missing in it, and the first one tells more.
    const raw = plain && !plain.truncated ? plain : first, status = raw === first ? found : parse(raw);
    // Somebody has solved the last conflict in between. The rows would name a renamed file twice, and the stage would be the one from before.
    if (again && raw !== first && !status.entries.some(entry => conflicted(entry.code))) return snapshot(repo,again - 1);
    const all: Unseen[] = [], rows: Unseen[] = [], listed: Partial<Record<Layer,number>> = {};
    let conflicts = 0, truncated = status.truncated;
    for (const entry of status.entries) {
        const {code,path,from,submodule} = entry;
        const add = (layer: Layer, letter: string, earlier?: string) => {
            const row = {id:rowId(layer,path),path,code:letter,layer,entry,...(earlier ? {from:earlier} : {}),...(submodule ? {submodule} : {})};
            all.push(row);
            if ((listed[layer] = (listed[layer] ?? 0) + 1) > rowLimit) truncated = true; else rows.push(row);
        };
        // Not of the user, and gone in a moment.
        if (code === "??") { if (!isMountMarker(path)) add("untracked","?"); }
        else if (conflicted(code)) { conflicts++; add("conflict","U"); }
        else {
            if (code[0] !== ".") add("staged",code[0],code[0] === "R" || code[0] === "C" ? from : undefined);
            if (code[1] !== ".") add("unstaged",code[1],code[1] === "R" || code[1] === "C" ? from : undefined);
        }
    }
    const waiting = await waitingSubmodules(repo,rows),
        // Few have such a setting, and every look at the folder would ask for the names.
        sent = status.branch && pushName(repo,status.branch) !== undefined ? pushRemote(repo,status.branch,await remoteNames(repo)) : undefined;
    const changes = (await identify(repo,rows)).map(row => waiting.has(row.id) ? {...row,behind:true} : row), running = surviving(repo.commonDir)?.cwd === repo.cwd, {untrusted} = repo;
    const active = await operation(repo,status.branch);
    const refsHash = digest(refs.out,config,status.head,status.branch);
    return {repository:repo.name,common:repo.common,branch:status.branch,detached:status.detached,head:status.head,index,upstream:status.upstream,...(isMeant(repo,status.branch) ? {meant:true} : {}),ahead:status.ahead,behind:status.behind,...(sent ? {pushRemote:sent} : {}),
        changes,all,unlisted:status.unlisted,unlistedNew:status.unlistedNew,conflicts,truncated,operation:active,...(running ? {running} : {}),...(untrusted ? {untrusted} : {}),refs:refsHash,
        stamp:digest(refsHash,index,raw.out,JSON.stringify([active,running,untrusted,sent,...waiting]),...changes.map(c => c.seen))};
}
export const publicStatus = ({changes,all:_all,unlistedNew:_unlistedNew,...rest}: Snapshot): Status => ({...rest,changes:changes.map(({entry:_entry,...row}) => row)});

/** Commit ID of a name that Git itself listed or created. */
export async function commitOf(repo: Repository, name: string) {
    const sha = await maybe(repo,["rev-parse","--verify","--quiet","--end-of-options",name + "^{commit}"]);
    return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}
export async function requireCommit(repo: Repository, name: string) {
    const sha = await commitOf(repo,name);
    if (!sha) throw new ServerError("missing","커밋이나 브랜치가 더 이상 없습니다. 현재 상태를 다시 확인하세요.");
    return sha;
}
/** A clone of only the newest commits (`--depth`). Git takes the oldest of them for first commits, with every file as their own. */
/** A clone that gets the content of files only when somebody needs it (`--filter=blob:none`). Questions contact nobody, so there it can be missing. */
export const isWithoutContent = ({settings}: Repository) => settings.own.some(([key]) => key === "extensions.partialclone" || /^remote\..*\.promisor$/s.test(key));
export const isShallow = (repo: Repository) => existsSync(join(repo.commonDir,"shallow"));
export const isCutOff = (repo: Repository, sha: string) => isShallow(repo) && fileText(join(repo.commonDir,"shallow"),16 * 1024 * 1024).split("\n").includes(sha);
export const isAncestor = async (repo: Repository, older: string, newer: string) =>
    (await read(repo,["merge-base","--is-ancestor",older,newer],{codes:[0,1]})).code === 0;
/** Known to be on a remote, as of the last fetch or push. */
export const published = async (repo: Repository, sha: string) =>
    (await text(repo,["for-each-ref","--count=1","--format=x",`--contains=${sha}`,"refs/remotes"])).trim() !== "";
