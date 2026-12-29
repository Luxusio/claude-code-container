import { ServerError } from "../../server/adapters/errors.js";
import { place, type Lanes } from "../domain/lanes.js";
import type { Branch, CommitDetail, CommitInfo, FileChange, GraphPage, GraphRow, LostCommit, ReflogEntry, References, Stash, Tag } from "../domain/model.js";
import { parseNames, records } from "../domain/porcelain.js";
import { digest, requireCommit, type Repository } from "./repository.js";
import { maybe, read, text } from "./run.js";

/** Commit IDs and parents of one state of the history. About 90 bytes per commit in a single string. */
interface Graph { id: string; list: string; starts: Int32Array; total: number; capped: boolean; lanes: Map<number,Lanes>; reached: number; work?: number }
const step = 200, commitLimit = 300000, kept = 2;
const graphs: Graph[] = [];

interface Tips { head?: string; from: string[]; stashes: string[] }
async function tips(repo: Repository, scope: "all" | "head"): Promise<Tips> {
    const head = await maybe(repo,["rev-parse","--verify","--quiet","HEAD"]);
    if (scope === "head") return {head,from:head ? [head] : [],stashes:[]};
    const [raw,stashes] = await Promise.all([
        text(repo,["for-each-ref","--format=%(objecttype) %(objectname) %(*objecttype) %(*objectname)","refs/heads","refs/remotes","refs/tags"],{limit:32 * 1024 * 1024}),stashList(repo)]);
    const found = new Set(head ? [head] : []);
    for (const row of raw.split("\n")) {
        const [type,sha,peeled,target] = row.split(" ");
        if (type === "commit") found.add(sha); else if (peeled === "commit") found.add(target);
    }
    return {head,from:[...found],stashes:stashes.map(s => s.sha)};
}
/** The commits that Git makes beside a stash, for the index and for new files. */
const helpersOf = (parents: Iterable<string[]>) => new Set([...parents].flatMap(all => all.slice(1)));
/** A stash is one line of the graph, above the commit it was made on. Its helper commits, for the index and for new files, are left out. */
async function withoutHelpers(repo: Repository, out: Buffer, stashes: string[]) {
    if (!stashes.length) return out;
    const own = new Map(records((await text(repo,["log","--no-walk=unsorted","--no-show-signature","--stdin","--format=%H%x00%P%x00"],{input:stashes.join("\n") + "\n"})),2)
        .map(([sha,parents]) => [sha,parents.split(" ")]));
    const helpers = helpersOf(own.values());
    return Buffer.from(out.toString("latin1").split("\n").flatMap(line => {
        const sha = line.split(" ",1)[0], parents = own.get(sha);
        return helpers.has(sha) ? [] : [parents ? sha + " " + parents[0] : line];
    }).join("\n"),"latin1");
}
const building = new Map<string,Promise<Graph>>();
async function build(repo: Repository, id: string, {head,from,stashes}: Tips): Promise<Graph> {
    const known = graphs.find(g => g.id === id);
    if (known) { graphs.splice(graphs.indexOf(known),1); graphs.push(known); return known; }
    const running = building.get(id);
    if (running) return running;
    const task = (async () => {
        const {out:all} = from.length ? await read(repo,["rev-list","--topo-order","--parents","--max-count=" + (commitLimit + 1),"--stdin"],{input:[...from,...stashes].join("\n") + "\n",limit:128 * 1024 * 1024,timeout:90000}) : {out:Buffer.alloc(0)};
        const out = await withoutHelpers(repo,all,stashes);
        const starts = new Int32Array(commitLimit + 2);
        let total = 0;
        for (let at = 0; at < out.length && total <= commitLimit;) { starts[total++] = at; const next = out.indexOf(10,at); at = next < 0 ? out.length : next + 1; }
        const capped = total > commitLimit;
        if (capped) total = commitLimit; else starts[total] = out.length;
        const graph: Graph = {id,list:out.toString("latin1"),starts:starts.slice(0,total + 1),total,capped,lanes:new Map(),reached:0};
        // The first lane waits for HEAD from the top on, so it stays in its place whatever other branches do.
        const first = head && position(graph,head) !== undefined ? [head] : [];
        graph.lanes.set(0,first);
        if (first.length) graph.work = joins(graph,first);
        graphs.push(graph);
        while (graphs.length > kept) graphs.shift();
        return graph;
    })().finally(() => building.delete(id));
    building.set(id,task);
    return task;
}
const commitAt = (graph: Graph, i: number) => { const [sha,...parents] = graph.list.slice(graph.starts[i],graph.starts[i + 1] - 1).split(" "); return {sha,parents}; };
function lanesAt(graph: Graph, page: number) {
    while (graph.reached < page) {
        const lanes = [...graph.lanes.get(graph.reached)!];
        for (let i = graph.reached * step, end = Math.min(graph.total,i + step); i < end; i++) { const {sha,parents} = commitAt(graph,i); place(lanes,sha,parents); }
        graph.lanes.set(++graph.reached,lanes);
    }
    return [...graph.lanes.get(page)!];
}
/** The first line where a commit uses the lane that waits for HEAD. */
function joins(graph: Graph, first: Lanes) {
    const lanes = [...first];
    for (let i = 0; i < graph.total; i++) {
        const {sha,parents} = commitAt(graph,i), {lane,out} = place(lanes,sha,parents);
        if (lane === 0 || out.includes(0)) return i;
    }
}
function position(graph: Graph, sha: string) {
    // A line starts with the commit itself. The same ID later in a line is a parent.
    if (graph.list.startsWith(sha)) return 0;
    const at = graph.list.indexOf("\n" + sha);
    if (at < 0) return undefined;
    let low = 0, high = graph.total;
    while (low < high) { const middle = (low + high) >> 1; if (graph.starts[middle] < at + 1) low = middle + 1; else high = middle; }
    return low < graph.total ? low : undefined;
}
const infoFormat = "%H%x00%s%x00%an%x00%at%x00";
async function info(repo: Repository, shas: string[]) {
    if (!shas.length) return new Map<string,CommitInfo>();
    const raw = await text(repo,["log","--no-walk=unsorted","--no-show-signature","--stdin","--format=" + infoFormat],{input:shas.join("\n") + "\n",limit:16 * 1024 * 1024});
    return new Map(records(raw,4).map(([sha,subject,author,at]) => [sha,{sha,subject:subject.slice(0,1000),author:author.slice(0,200),at:Number(at)}]));
}
/** Commits in the order Git gives them, limited to `count`. `args` never contain page text. */
export async function commits(repo: Repository, args: string[], count = 50): Promise<{commits: CommitInfo[]; total: number}> {
    const [raw,total] = await Promise.all([
        text(repo,["log","--no-show-signature","--topo-order","--max-count=" + count,"--format=" + infoFormat,...args,"--"]),
        text(repo,["rev-list","--count",...args,"--"])]);
    return {total:Number(total),commits:records(raw,4).map(([sha,subject,author,at]) => ({sha,subject,author,at:Number(at)}))};
}

/** One page of the history. `id` names the history that the page already shows. */
export async function graphPage(repo: Repository, {graph:wanted,scope = "all",from,count,locate}: {graph?: string; scope?: "all" | "head"; from: number; count: number; locate?: string}): Promise<GraphPage> {
    let graph = wanted ? graphs.find(g => g.id === wanted) : undefined;
    if (!graph) {
        const start = await tips(repo,scope);
        graph = await build(repo,digest(repo.common,scope,start.head ?? "",...start.from,"stashes",...start.stashes),start);
    }
    const at = locate ? position(graph,locate) : undefined;
    if (at !== undefined) from = Math.max(0,at - Math.floor(count / 2));
    from = Math.min(from,Math.max(0,graph.total - 1));
    const page = Math.floor(from / step), lanes = lanesAt(graph,page);
    const rows: Omit<GraphRow,"subject" | "author" | "at" | "refs">[] = [];
    for (let i = page * step, end = Math.min(graph.total,from + count); i < end; i++) {
        const {sha,parents} = commitAt(graph,i), placed = place(lanes,sha,parents);
        if (i >= from) rows.push({sha,parents,...placed});
    }
    const [details,names] = await Promise.all([info(repo,rows.map(r => r.sha)),labels(repo)]);
    return {graph:graph.id,total:graph.total,capped:graph.capped,from,...(at === undefined ? {} : {at}),...(graph.work === undefined ? {} : {work:graph.work}),...(wanted && wanted !== graph.id ? {reset:true} : {}),
        rows:rows.map(r => ({...r,...(details.get(r.sha) ?? {subject:"",author:"",at:0}),refs:names.get(r.sha) ?? []}))};
}
async function labels(repo: Repository) {
    const [raw,current,remotes,stashes] = await Promise.all([
        text(repo,["for-each-ref","--format=%(refname)%00%(objectname)%00%(*objectname)%00","refs/heads","refs/remotes","refs/tags"],{limit:32 * 1024 * 1024}),
        maybe(repo,["symbolic-ref","--quiet","HEAD"]),text(repo,["remote"]),stashList(repo)]);
    const remoteHeads = new Set(remotes.split(/\r?\n/).filter(Boolean).map(r => `refs/remotes/${r}/HEAD`));
    const loose = current === undefined ? await maybe(repo,["rev-parse","--verify","--quiet","HEAD"]) : undefined;
    const map = new Map<string,GraphRow["refs"]>(stashes.map(({sha,name}) => [sha,[{name,kind:"stash"}]]));
    for (const [ref,sha,peeled] of records(raw,3)) {
        if (remoteHeads.has(ref) || /^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue;
        const kind = ref.startsWith("refs/heads/") ? "head" as const : ref.startsWith("refs/remotes/") ? "remote" as const : "tag" as const;
        const target = peeled || sha, list = map.get(target) ?? [];
        list.push({name:ref.replace(/^refs\/(heads|remotes|tags)\//,""),kind,...(ref === current ? {current:true} : {})});
        map.set(target,list);
    }
    // Without a branch only this name tells where one is.
    if (loose) map.set(loose,[{name:"HEAD",kind:"head",current:true},...(map.get(loose) ?? [])]);
    return map;
}
/** Newest matches in message, author or commit ID. The words are data for Git, never a pattern or an option. */
export async function search(repo: Repository, words: string): Promise<CommitInfo[]> {
    const find = async (option: string) => {
        const raw = await text(repo,["log","--all","--no-show-signature","-i","--fixed-strings","--max-count=100",option + words,"--format=" + infoFormat,"--"],{timeout:30000});
        return records(raw,4).map(([sha,subject,author,at]) => ({sha,subject,author,at:Number(at)}));
    };
    const byId = /^[0-9a-f]{4,64}$/i.test(words) ? await maybe(repo,["rev-parse","--verify","--quiet",words + "^{commit}"]) : undefined;
    // Of a stash only the commit itself is something that the user made.
    const own = await maybe(repo,["rev-parse","--verify","--quiet","refs/stash"]) ? await maybe(repo,["log","-1","--no-show-signature","--format=%P","refs/stash","--"]) : undefined;
    const helpers = helpersOf(own ? [own.split(" ")] : []);
    const rows = [...(byId ? (await info(repo,[byId])).values() : []),...(await Promise.all([find("--grep="),find("--author=")])).flat()];
    return [...new Map(rows.filter(r => r.sha === byId || !helpers.has(r.sha)).map(r => [r.sha,r])).values()].sort((a,b) => Number(b.sha === byId) - Number(a.sha === byId) || b.at - a.at).slice(0,100);
}

const fileLimit = 2000;
/** Files that differ between two commits. Without `from`, everything in `to`. */
export async function compare(repo: Repository, from: string | undefined, to: string): Promise<{files: FileChange[]; truncated: boolean}> {
    const base = from ?? (await maybe(repo,["hash-object","-t","tree","--stdin"],{input:""}))!;
    const look = (renames: string, codes: number[]) => read(repo,["diff-tree","-r","-z","--name-status",renames,"--no-ext-diff","--end-of-options",base,to],{limit:2 * 1024 * 1024,codes});
    // To find a renamed file Git reads the content, and a clone made without it (`--filter=blob:none`) may not have that yet.
    const first = await look("-M",[0,128]), {out,truncated} = first.code === 128 ? await look("--no-renames",[0]) : first;
    const files = parseNames(out.toString("utf8"));
    return {files:files.slice(0,fileLimit),truncated:truncated || files.length > fileLimit};
}
/** Git puts the new files of a stash into a commit of their own, its third parent. */
async function newOf(repo: Repository, fresh?: string): Promise<{files: FileChange[]; truncated: boolean}> {
    const none = {files:[],truncated:false};
    if (!fresh) return none;
    const [parents,subject] = (await text(repo,["log","-1","--no-show-signature","--format=%P%x00%s",fresh,"--"])).split("\0");
    if (parents || !subject.startsWith("untracked files on ")) return none;
    const {files,truncated} = await compare(repo,undefined,fresh);
    return {files:files.map(file => ({...file,kept:fresh})),truncated};
}
export async function commitDetail(repo: Repository, name: string, parent?: string): Promise<CommitDetail> {
    const sha = await requireCommit(repo,name);
    const raw = await text(repo,["log","-1","--no-show-signature","--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%cn%x00%ct%x00%s%x00%b%x00",sha,"--"],{limit:1024 * 1024});
    const [,parentText,author,email,at,committer,committedAt,subject,body] = raw.split("\0");
    const parents = parentText ? parentText.split(" ") : [];
    if (parent && !parents.includes(parent)) throw new ServerError("invalid","이 커밋의 부모를 선택하세요.");
    const from = parent ?? parents[0], fresh = parents.length === 3 && from !== parents[2] ? parents[2] : undefined;
    const [changed,added] = await Promise.all([compare(repo,from,sha),newOf(repo,fresh)]), files = [...changed.files,...added.files];
    return {sha,subject,author,email,at:Number(at),committer,committedAt:Number(committedAt),body:(body ?? "").trimEnd().slice(0,64 * 1024),parents,
        files:files.slice(0,fileLimit),truncated:changed.truncated || added.truncated || files.length > fileLimit};
}

const refLimit = 3000;
const refFormat = "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(HEAD)%00%(upstream)%00%(worktreepath)%00%(committerdate:unix)%00%(contents:subject)%00%(symref)%00";
export async function references(repo: Repository): Promise<Omit<References,"worktrees">> {
    const refs = async (...kinds: `refs/${string}`[]) => records(await text(repo,["for-each-ref","--sort=-committerdate",refFormat,...kinds],{limit:16 * 1024 * 1024}),9);
    // Thousands of newer branches of colleagues must not push the user's own ones out.
    const [heads,others,remotes,stashes] = await Promise.all([
        refs("refs/heads"),refs("refs/remotes","refs/tags"),text(repo,["remote"]),stashList(repo)]);
    const remoteNames = remotes.split(/\r?\n/).filter(Boolean), remoteHeads = new Set(remoteNames.map(r => `refs/remotes/${r}/HEAD`));
    const branches: Branch[] = [], remote: Branch[] = [], tags: Tag[] = [];
    for (const [ref,sha,peeled,head,upstream,worktree,at,subject,symref] of [...heads.slice(0,refLimit),...others.slice(0,refLimit)]) {
        if (ref.startsWith("refs/tags/")) { tags.push({name:ref.slice(10),ref,sha:peeled || sha,annotated:peeled !== ""}); continue; }
        if (remoteHeads.has(ref) || /^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue;
        const branch: Branch = {name:ref.replace(/^refs\/(heads|remotes)\//,""),ref,sha,at:Number(at),subject:subject.slice(0,300),current:head === "*",...(upstream ? {upstream} : {}),...(worktree ? {worktree} : {}),
            ...(symref ? {alias:symref.replace(/^refs\/(heads|remotes)\//,"")} : {})};
        (ref.startsWith("refs/heads/") ? branches : remote).push(branch);
    }
    // Counting is only worth its time for the branches a person looks at.
    const tracked = await read(repo,["for-each-ref","--sort=-committerdate","--count=100","--format=%(refname)%00%(upstream:track,nobracket)%00","refs/heads"],{timeout:8000}).then(r => new Map(records(r.out.toString("utf8"),2) as [string,string][]),() => new Map<string,string>());
    for (const b of branches) { const track = tracked.get(b.ref); if (track) b.track = track; }
    return {branches,remotes:remote,tags,stashes,remoteNames,truncated:heads.length > refLimit || others.length > refLimit};
}
export async function stashList(repo: Repository): Promise<Stash[]> {
    const isThere = async () => await maybe(repo,["rev-parse","--verify","--quiet","refs/stash"]) !== undefined;
    if (!await isThere()) return [];
    const raw = await text(repo,["log","-g","--no-show-signature","--max-count=200","--format=%H%x00%gd%x00%gs%x00%ct%x00","refs/stash","--"])
        // The last one can be taken away in between.
        .catch(async (error: unknown) => { if (await isThere()) throw error; return ""; });
    return records(raw,4).map(([sha,name,message,at],i) => ({sha,name:"stash@{" + i + "}",message:message || name,at:Number(at)}));
}
/**
 * Newest ends of history that nothing leads to: deleted branches, commits of a removed working copy, deleted stashes.
 * Git looks at every object for this, so it is only done when the user asks.
 */
export async function lostCommits(repo: Repository): Promise<{entries: LostCommit[]; truncated: boolean}> {
    const {out,truncated} = await read(repo,["fsck","--no-reflogs","--connectivity-only","--no-progress"],{limit:16 * 1024 * 1024,timeout:110000,codes:Array.from({length:32},(_,i) => i)});
    // Only the newest stash has a name of its own. The others stand in its list of moves.
    const kept = new Set((await stashList(repo)).map(entry => entry.sha));
    const shas = [...out.toString("utf8").matchAll(/^dangling commit ([0-9a-f]{40,64})$/gm)].map(match => match[1]).filter(sha => !kept.has(sha));
    if (!shas.length) return {entries:[],truncated};
    const raw = await text(repo,["log","--no-walk=sorted","--no-show-signature","--stdin","--format=" + infoFormat + "%P%x00"],{input:shas.join("\n") + "\n",limit:16 * 1024 * 1024});
    return {entries:records(raw,5).slice(0,200).map(([sha,subject,author,at,parents]) => ({sha,subject:subject.slice(0,1000),author:author.slice(0,200),at:Number(at),stash:parents.includes(" ") && /^(WIP on|On) /.test(subject)})),
        truncated:truncated || shas.length > 200};
}
/** Earlier positions of HEAD or a branch. `lost`: no branch, tag or stash leads there any more. */
export async function reflog(repo: Repository, ref = "HEAD"): Promise<ReflogEntry[]> {
    if (await maybe(repo,["rev-parse","--verify","--quiet","--end-of-options",ref]) === undefined) return [];
    const raw = await text(repo,["log","-g","--no-show-signature","--max-count=300","--format=%H%x00%gs%x00%gd%x00%ct%x00%s%x00","--date=unix",ref,"--"]);
    const rows = records(raw,5);
    const shas = [...new Set(rows.map(r => r[0]))];
    const stashes = (await stashList(repo)).map(entry => entry.sha);
    const lost = new Set(shas.length ? (await text(repo,["rev-list","--stdin","--not","--branches","--remotes","--tags",...stashes],{input:shas.join("\n") + "\n",limit:16 * 1024 * 1024})).split("\n") : []);
    const short = ref.replace(/^refs\/heads\//,"");
    return rows.map(([sha,action,when,at,subject],i) =>
        ({sha,name:short + "@{" + i + "}",action,at:Number(/\{(\d+)/.exec(when)?.[1] ?? at),subject,lost:lost.has(sha)}));
}
