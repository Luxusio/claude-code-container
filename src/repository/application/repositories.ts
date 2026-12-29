import { assign, chooseBase, isSame, leftText, objections, parseRemote, RepositoryError, targetBranch, tooLong, type Base, type Copy, type GitLink, type LeftContainer, type Repository } from "../domain/index.js";
import type { Git, Ports, ProjectView } from "../ports/index.js";
import type { Agreed, BranchCheck, BranchEnd, LookOptions, Seen, WorkingCopies } from "./working-copies.js";

export interface Wanted { repository: string; mode: "shared" | "fork"; base?: string; branch?: string }
export interface Prepared { repository: string; checkout: string; path: string; branch: string; base: string }
interface Member { checkout: ProjectView["checkouts"][number]; link: GitLink; repository?: Repository; copy?: Copy }

/** What makes or deletes a folder or branch is left out: `folders` does that, and deletes only after a look. */
type OtherPorts = Omit<Ports,"git" | "sessionsIn" | "holdFolder" | "beforeRemove" | "removals">
    & {git: Omit<Git,"removeWorktree" | "deleteBranch" | "addWorktree" | "createBranch">};
export function createRepositories(ports: OtherPorts, folders: WorkingCopies) {
    const {git,places,store,projects,exclusive,operations,clock} = ports;
    const copyOf = (id: string) => store.read().copies.find(c => c.id === id);
    const guarded = <T>(repository: Repository, work: () => Promise<T>) => ports.guard(repository.common,work);

    function projectOf(id: string) {
        const project = projects.list(true).find(p => p.id === id);
        if (!project) throw new RepositoryError("unknown-project","Select a registered project.");
        return project;
    }
    const {isCopy} = folders;
    /** What the record of a copy says once its connection leads to another folder: the user moved the copy, or connected something else. */
    function followed(copy: Copy, folder: string, link: GitLink): Partial<Copy> {
        // A folder that the user made stays theirs. The record of the lost copy can be removed on its own.
        if (!isCopy(copy,folder,link)) return {checkout:undefined};
        const earlier = [...new Set([...copy.earlier ?? [],copy.path])].filter(path => path !== folder);
        return {path:folder,identity:places.identity(folder),earlier};
    }
    /** Connected folders with their repository. The files decide, saved records only keep the IDs. */
    function observe(project: string): Member[] {
        const {checkouts} = projectOf(project);
        const links = checkouts.map(c => c.state === "ready" ? git.link(c.path) : {kind:"none"} as GitLink);
        const known = new Set(projects.list(true).flatMap(p => p.checkouts.map(c => c.id)));
        // Until a copy is complete, only its planned path is known.
        const isHere = (copy: Copy, {path,state}: Member["checkout"], link: GitLink) =>
            copy.state === "planned" ? copy.path === path : state === "ready" && isCopy(copy,path,link);
        return store.update(records => {
            for (const id of Object.keys(records.members)) if (!known.has(id)) delete records.members[id];
            return checkouts.map((checkout,i) => {
                let copy = records.copies.find(c => c.checkout === checkout.id)
                    ?? records.copies.find(c => !known.has(c.checkout ?? "") && isHere(c,checkout,links[i]));
                // The user connected a copy again that was disconnected earlier.
                if (copy && copy.checkout !== checkout.id) Object.assign(copy,{checkout:checkout.id,project});
                // Also at the same path another directory can be connected now, for example one that was restored from a backup.
                const isElsewhere = copy && checkout.state === "ready" && (copy.path !== checkout.path
                    || (copy.state !== "planned" && !isSame(copy.identity,places.identity(checkout.path))));
                if (copy && isElsewhere) {
                    Object.assign(copy,followed(copy,checkout.path,links[i]));
                    if (!copy.checkout) copy = undefined;
                }
                if (copy && !records.members[checkout.id]) records.members[checkout.id] = {repository:copy.repository};
                const repository = assign(records,checkout.id,links[i],clock.id,places.exists);
                if (copy && repository && copy.repository !== repository.id) copy.repository = repository.id;
                return {checkout,link:links[i],repository:repository && {...repository},copy:copy && {...copy}};
            });
        });
    }
    function membersOf(project: string, repository: string) {
        const members = observe(project).filter(m => m.repository?.id === repository);
        if (!members.length) throw new RepositoryError("unknown-repository","This repository is not connected to the project.");
        return members;
    }
    /** The folder that sessions share: the copy made for that, or the user's own one. Never a fork, which belongs to another task,
     *  and in a managed repository no other folder either: a worktree that the user connects there is one of a task too. */
    const sharedOf = (members: Member[]) => members.find(m => m.copy ? m.copy.shared : m.repository?.kind !== "managed");
    /** Nothing is made, taken back or forgotten while nobody can look at the folder. */
    function reachable(path: string) {
        if (places.isAway(path)) throw new RepositoryError("folder-away","The drive of the folder " + path + " does not answer. Connect it again, then try again.",{path});
    }
    function usable({checkout,link}: Member) {
        if (checkout.state === "away") reachable(checkout.path);
        if (checkout.state !== "ready") throw new RepositoryError("folder-missing","The folder " + checkout.path + " was moved or deleted. Connect its new location.",{checkout:checkout.id});
        if (link.kind === "broken") throw new RepositoryError("links-broken","The Git links of " + checkout.path + " do not match its path. CCC does not change them. Repair them with Git, for example `git worktree repair`.",{checkout:checkout.id});
    }

    async function branchState(common: string, branch: string) {
        const found = await git.candidates(common,branch);
        const at = (ref: string) => found.find(f => f.ref === ref)?.sha;
        return {local:at("refs/heads/" + branch),remote:at("refs/remotes/origin/" + branch)};
    }
    /** The base in a managed original is the state of the remote. Asks if this project has local commits on top, for example from a local merge. */
    async function baseOf(project: string, repository: Repository, name: string, sharing = false) {
        const {common} = repository, managed = repository.kind === "managed";
        const base = chooseBase(name,await git.candidates(common,name),managed,repository.id);
        if (!managed || sharing || base.ref !== "refs/remotes/origin/" + name) return base;
        const folder = sharedOf(observe(project).filter(m => m.repository?.id === repository.id))?.checkout.path;
        const foreign = new Set(projects.list(true).filter(p => p.id !== project).flatMap(p => p.checkouts.map(c => c.path)));
        const local: Base[] = [];
        for (const {ref,sha,path} of await git.followers(common,name))
            if (((path !== undefined && path === folder) || (ref === "refs/heads/" + name && !foreign.has(path ?? ""))) && !await git.ancestor(common,sha,base.sha)) local.push({ref,sha});
        if (local.length) throw new RepositoryError("base-ambiguous","The local branch has commits that the remote branch " + name + " does not have. Choose one of them.",{base:name,candidates:[base,...local],repository:repository.id});
        return base;
    }
    async function refuseUsedBranch(common: string, branch: string) {
        const used = (await git.worktrees(common)).find(w => w.branch === branch);
        if (!used) return;
        const checkout = projects.list(true).flatMap(p => p.checkouts.map(c => ({project:p.id,checkout:c.id,path:c.path}))).find(c => c.path === used.path);
        throw new RepositoryError("branch-in-use","The branch " + branch + " is already checked out in " + used.path + ".",{branch,path:used.path,...checkout});
    }
    const noDefault = (repository: Repository) => new RepositoryError("default-missing","The remote of " + repository.name + " names no default branch. Choose a base branch, or set the default branch on the server.");
    /** Decides everything about a new copy and changes nothing. */
    async function plan(request: string, project: string, repository: Repository, from: {base?: string; branch?: string; folder?: string; existing?: boolean; sharing?: boolean}): Promise<Copy> {
        const {common} = repository, managed = repository.kind === "managed";
        const branch = places.branchName(from.branch ?? "ccc/" + places.digest(request).slice(0,8));
        let base: Base | undefined;
        if (from.base !== undefined) base = await baseOf(project,repository,from.base,from.sharing);
        const {local,remote} = await branchState(common,branch);
        let start = local ?? remote;
        if (start && base && !await git.ancestor(common,base.sha,start))
            throw new RepositoryError("branch-exists","The branch " + branch + " exists and does not contain this base. Choose another branch name.",{branch,base});
        if (!start && from.existing) throw new RepositoryError("base-missing","The branch " + branch + " does not exist any more.",{base:branch});
        if (start) base ??= {ref:local ? "refs/heads/" + branch : "refs/remotes/origin/" + branch,sha:start};
        else {
            if (!base && managed) {
                if (!repository.defaultBranch) throw noDefault(repository);
                base = await baseOf(project,repository,repository.defaultBranch);
            }
            if (!base && from.folder) {
                const {head,branch:current} = await git.status(from.folder);
                if (head) base = {ref:current ? "refs/heads/" + current : head,sha:head};
            }
            if (!base) throw new RepositoryError("repository-empty","This repository has no commit to start from. Commit something first.");
            start = base.sha;
        }
        if (local) await refuseUsedBranch(common,branch);
        const obstacle = local ? undefined : await git.obstacle(common,branch);
        if (obstacle) throw new RepositoryError("branch-invalid","Git cannot have the branch " + branch + " beside " + obstacle + ". Choose another branch name.",{branch,obstacle});
        const path = folders.place(common,branch);
        // Git writes a new branch into a file with this name first.
        if (places.isTooLong(path) || (!local && places.isTooLong(common + "/refs/heads/" + branch + ".lock"))) throw tooLong();
        if (places.exists(path)) throw new RepositoryError("folder-in-way","A folder is already at " + path + ". Move it or choose another branch name.",{path});
        return {id:clock.id(),request,project,repository:repository.id,path,branch,start,base,newBranch:!local,
            ...(!local && remote ? {upstream:"origin/" + branch} : {}),...(from.sharing ? {shared:true} : {}),state:"planned",at:clock.now()};
    }

    const named = (files: string[]) => files.slice(0,5).join(", ") + (files.length > 5 ? " and " + (files.length - 5) + " more" : "");
    /** What this very call did. */
    interface Did { maker: ReturnType<WorkingCopies["maker"]>; filled?: boolean; checkout?: string }
    interface Work { copy: Copy; repository: Repository; fresh: boolean; did: Did }
    const isReady = (copy: Copy) => {
        const current = copyOf(copy.id);
        if (!current) throw new RepositoryError("unknown-copy","This working copy was removed.");
        return current.state === "ready" && !!current.checkout;
    };
    /** Makes the plan real, from wherever an earlier attempt stopped. */
    async function build({copy,repository,did}: Pick<Work,"copy" | "repository" | "did">) {
        const {common} = repository;
        if (isReady(copy)) return;
        if (!places.exists(copy.path)) {
            const {local} = await branchState(common,copy.branch);
            if (local === undefined && !copy.newBranch) throw new RepositoryError("base-missing","The branch " + copy.branch + " was deleted meanwhile.");
            if (local === undefined) await did.maker.addBranch(copy.branch,copy.start);
            else if (local !== copy.start) throw new RepositoryError("branch-exists","The branch " + copy.branch + " changed meanwhile. Try again.",{branch:copy.branch});
            await refuseUsedBranch(common,copy.branch);
            await did.maker.addFolder(copy.path,copy.branch);
        }
        const link = git.link(copy.path);
        if (link.kind !== "worktree" || link.common !== common) throw new RepositoryError("folder-in-way","A folder is already at " + copy.path + ". Move it or choose another branch name.",{path:copy.path});
        const at = (await git.worktrees(common)).find(w => w.path === copy.path);
        if (at?.branch !== copy.branch) throw new RepositoryError("folder-in-way","Another worktree is already at " + copy.path + ".",{path:copy.path});
        // Also when the branch exists already: an earlier attempt may have ended right after creating it.
        if (copy.newBranch && copy.upstream) await git.follow(common,copy.branch,copy.upstream);
        if (!await git.complete(link.directory)) {
            // The folder of an earlier attempt was on disk for a while, and Git would overwrite what somebody did there.
            const changed = did.maker.madeFolder() ? [] : (await git.foreign(copy.path,copy.start)).changed;
            if (changed.length) throw new RepositoryError("files-changed","These files in " + copy.path + " are not as in the start commit: " + named(changed) + ". Move or delete them, then continue.",{files:changed.slice(0,20)});
            await git.fill(copy.path,copy.branch);
        }
        did.filled = true;
    }
    async function connect({copy,repository,did}: Pick<Work,"copy" | "repository" | "did">) {
        if (isReady(copy)) return;
        const link = git.link(copy.path);
        if (link.kind !== "worktree") throw new RepositoryError("folder-missing","The folder " + copy.path + " was moved or deleted meanwhile.");
        const checkout = did.checkout = projects.connect(copy.project,copy.path).checkouts.find(c => c.path === copy.path)!.id;
        store.update(records => {
            Object.assign(records.copies.find(c => c.id === copy.id) ?? {},{state:"ready",checkout,identity:places.identity(copy.path),registration:places.identity(link.directory)});
            records.members[checkout] = {repository:repository.id,head:copy.start};
        });
    }
    /** The folder was on disk for a while, so somebody may have used it although CCC did not offer it yet. */
    async function untouched({copy,did}: Work) {
        if (!did.filled) { const {added,changed} = await git.foreign(copy.path,copy.start); return !added.length && !changed.length; }
        const seen = await inspect({...copy,state:"ready",identity:places.identity(copy.path)});
        // Its first commit is not work of this copy, wherever else it exists. A session whose folder cannot be found does not
        // count: a folder of this copy where one began is there and found, or its loss shows as a change, or it held no work.
        return seen.head === copy.start && !seen.ignored.length && !seen.tags.length
            && seen.objections.every(o => o.code === "unpushed");
    }
    /** Takes back only what this very call created and nobody has used. */
    const undo = (item: Work) => item.did.maker.madeFolder() ? folders.vacate(item.copy.path,() => takeBack(item)) : takeBack(item);
    async function takeBack(item: Work) {
        const {copy,fresh,did} = item, folder = did.maker.madeFolder();
        if (folder) {
            if (!await untouched(item)) throw new RepositoryError("dirty","This folder is in use.");
            const identity = places.identity(copy.path);
            if (did.checkout && identity && projects.release(copy.project,did.checkout,identity) === "last")
                throw new RepositoryError("last-folder","The project has no other folder.");
        }
        // Git calls the rest of an unfinished checkout a change.
        await did.maker.takeBack(!did.filled);
        if (fresh || folder) store.update(records => { records.copies = records.copies.filter(c => c.id !== copy.id); });
    }
    /** Copies that this server is working on right now. Between two steps nothing in Git shows that. */
    const making = new Set<string>();
    const stillMaking = () => new RepositoryError("unfinished","This working copy is still being prepared. Wait until that has ended.");
    /** Every window shows that they are being made, so each of them hears of the end too, however it went. */
    async function marked<T>(copies: Copy[], work: () => Promise<T>) {
        for (const {id} of copies) making.add(id);
        try { return await work(); }
        finally {
            for (const {id} of copies) making.delete(id);
            for (const project of new Set(copies.map(c => c.project))) ports.changed(project);
        }
    }
    /** All copies of one request, or none of them. */
    const make = (work: Work[]) => marked(work.map(w => w.copy),() => makeAll(work));
    async function makeAll(work: Work[]) {
        const each = async (step: (item: Work) => Promise<void>) => (await Promise.allSettled(work.map(item => guarded(item.repository,() => step(item)))))
            .flatMap(r => r.status === "rejected" ? [r.reason as Error & {code?: string}] : []);
        // The project shows the folders only when all are complete, so no session starts in one that is taken back.
        let errors = await each(build);
        if (!errors.length) errors = await each(connect);
        if (!errors.length) return;
        // An unknown outcome is kept as it is, so the same request can continue it.
        const unknown = errors.find(e => e.code === "unconfirmed");
        if (unknown) throw unknown;
        const left: string[] = [];
        for (const item of work) await guarded(item.repository,() => undo(item)).catch(() => left.push(item.copy.path));
        if (left.length) throw new RepositoryError(errors[0].code ?? "failed",errors[0].message + " These folders were left, because they may hold work: " + left.join(", ") + ".",{left});
        throw errors[0];
    }
    const planned = (request: string, repository: string) => store.read().copies.find(c => c.request === request && c.repository === repository);
    /** The user deleted this copy with Git. What is noted about it must not keep a new one from its place. */
    async function forgetLost({path,id}: Copy) {
        const lost = store.read().copies.find(c => c.path === path && c.id !== id && c.state === "ready");
        if (!lost || places.isAway(path) || places.exists(path)) return;
        const common = store.read().repositories.find(r => r.id === lost.repository)?.common;
        if (common && places.exists(common) && (await git.worktrees(common)).some(w => w.path === path)) return;
        store.update(records => { records.copies = records.copies.filter(c => c.id !== lost.id); });
    }
    /** Stores the plans before Git changes anything. A second process with the same request gets the first plan. */
    function save(plans: {copy: Copy; repository: Repository}[]): Work[] {
        return store.update(records => plans.map(({copy,repository}) => {
            const earlier = records.copies.find(c => c.request === copy.request && c.repository === copy.repository);
            if (!earlier && records.copies.some(c => c.path === copy.path))
                throw new RepositoryError("folder-in-way","Another working copy is being made at " + copy.path + ". Choose another branch name.",{path:copy.path});
            if (!earlier) records.copies.push(copy);
            return {copy:{...(earlier ?? copy)},repository,fresh:!earlier,did:{maker:folders.maker(repository.common)}};
        }));
    }
    const fetched = (repository: Repository) => guarded(repository,async () => {
        const {defaultBranch} = await git.refresh(repository.common,repository.url!);
        return store.update((records): Repository => {
            const known = records.repositories.find(r => r.id === repository.id);
            if (known) known.defaultBranch = defaultBranch;
            return {...repository,defaultBranch};
        });
    });
    function checked(repository: Repository) {
        if (repository.kind === "managed" && !places.exists(repository.common))
            throw new RepositoryError("source-missing","The managed original of " + repository.name + " is gone from " + repository.common + ".");
        return repository;
    }

    /** `offline` works with the commits that are already here. `existing` continues a branch and never creates one. */
    async function prepareAll(request: string, project: string, wanted: Wanted[], {offline = false,existing = false} = {}) {
        const found = wanted.map(item => ({item,members:membersOf(project,item.repository)}));
        const forks = found.filter(f => f.item.mode === "fork");
        const plans = await Promise.all(forks.map(async ({item,members}) => {
            let repository = checked(members[0].repository!);
            const earlier = planned(request,repository.id);
            if (earlier) return {copy:earlier,repository};
            const source = members.find(m => !m.copy);
            const make = () => plan(request,project,repository,{base:item.base,branch:item.branch,existing,folder:(source ?? members[0]).checkout.path});
            if (repository.kind === "managed" && !offline) {
                try { repository = await fetched(repository); }
                catch (error) {
                    const {code = "",message} = error as RepositoryError;
                    // The user may decide to start from what is here. That commit can be old, so CCC does not decide it.
                    const known = ["remote-unreachable","login-required","host-unknown"].includes(code) ? await make().catch(() => undefined) : undefined;
                    throw known ? new RepositoryError(code,message,{known:known.base}) : error;
                }
            } else if (repository.kind === "folder" && source) usable(source);
            return {copy:await make(),repository};
        }));
        const shared = new Map(await Promise.all(found.filter(f => f.item.mode === "shared").map(async ({item,members}) => {
            const {checkout} = await sharedFolder(request,project,members);
            const {head = "",branch} = await git.status(checkout.path);
            return [item.repository,{repository:item.repository,checkout:checkout.id,path:checkout.path,branch:branch ?? "",base:head}] as const;
        })));
        for (const {copy} of plans) await forgetLost(copy);
        const saved = save(plans);
        await make(saved);
        return {checkouts:wanted.map((item): Prepared => {
            const same = shared.get(item.repository);
            if (same) return same;
            const {copy} = saved.find(s => s.repository.id === item.repository)!;
            return {repository:item.repository,checkout:copyOf(copy.id)!.checkout!,path:copy.path,branch:copy.branch,base:copy.base.sha};
        })};
    }
    // Every step looks at Git first, so continuing after a lost answer is a repetition and not a second write.
    const again = async () => "not-done" as const;

    /** One original per computer and repository, whoever asks first. */
    function original(address: string): Promise<{repository: Repository; fresh: boolean}> {
        const remote = parseRemote(address);
        return exclusive("clone-" + places.digest(remote.key),async () => {
            const known = store.read().repositories.find(r => r.key === remote.key);
            if (known && places.exists(known.common)) return {repository:known,fresh:false};
            if (known && store.read().copies.some(c => c.repository === known.id)) checked(known);
            // The repository that was cloned from here follows another address by now. Whether it is still the same one here nobody knows.
            const isMoved = (path: string) => {
                const here = git.link(path);
                return here.kind === "repository" && store.read().repositories.some(r => r.kind === "managed" && r.common === here.common && r.key !== remote.key);
            };
            let directory = places.original(remote.key,remote.name);
            for (let n = 2; isMoved(directory); n++) directory = places.original(remote.key + " " + n,remote.name);
            const fresh = !places.exists(directory);
            if (fresh) await places.publish(directory,async partial => {
                const {defaultBranch} = await git.clone(remote.url,partial);
                if (!defaultBranch) throw new RepositoryError("repository-empty","This repository has no commits yet. Push a first commit, then add it again.");
            });
            // Also reached when an earlier CCC ended between the clone and this record.
            const link = git.link(directory);
            const {url = "",defaultBranch} = link.kind === "repository" ? await git.origin(link.common) : {};
            if (link.kind !== "repository" || !url || parseRemote(url).key !== remote.key) throw new RepositoryError("folder-in-way","Something else is at " + directory + ". Move it, then try again.",{path:directory});
            return store.update(records => {
                const value: Repository = {id:known?.id ?? clock.id(),kind:"managed",name:remote.name,common:link.common,key:remote.key,url,defaultBranch};
                records.repositories = [...records.repositories.filter(r => r.id !== value.id),value];
                return {repository:{...value},fresh};
            });
        });
    }
    /** The server moved the repository, or the user wants another way to it. Nothing changes unless the new address has the same history. */
    function moveOrigin(repository: Repository, address: string) {
        const remote = parseRemote(address);
        return exclusive("clone-" + places.digest(remote.key),() => guarded(repository,async () => {
            const isTaken = store.read().repositories.some(r => r.id !== repository.id && r.key === remote.key);
            if (isTaken) throw new RepositoryError("address-taken","CCC already has another original of the repository at " + remote.url + ".");
            if (!await git.serves(repository.common,remote.url)) throw new RepositoryError("address-other","Another repository is at " + remote.url + ".");
            const {defaultBranch} = await git.refresh(repository.common,remote.url);
            await git.setOrigin(repository.common,remote.url,url => { try { return parseRemote(url).key === repository.key; } catch { return false; } });
            store.update(records => {
                const known = records.repositories.find(r => r.id === repository.id);
                if (known) Object.assign(known,{key:remote.key,url:remote.url,name:remote.name,defaultBranch});
            });
        }));
    }
    /** The copy that sessions of this project share. Another project keeps its own. */
    function connectShared(request: string, project: string, asked: Repository, fresh = false) {
        let repository = asked;
        return exclusive("connect-" + repository.id,async () => {
            const member = sharedOf(observe(project).filter(m => m.repository?.id === repository.id));
            if (member && member.copy?.state !== "planned") { usable(member); return member.checkout.id; }
            let copy = store.read().copies.find(c => c.shared && c.project === project && c.repository === repository.id && c.state !== "removing");
            if (copy?.state === "ready") {
                // Disconnected earlier. If its folder is gone too, a new one is made.
                const link = git.link(copy.path);
                if (link.kind === "worktree" && isCopy(copy,copy.path,link)) {
                    projects.connect(project,copy.path);
                    const again = observe(project).find(m => m.copy?.id === copy!.id);
                    if (again) { ports.changed(project); return again.checkout.id; }
                }
                copy = undefined;
            }
            if (!copy) {
                if (!fresh) repository = await fetched(repository);
                const base = repository.defaultBranch;
                if (!base) throw noDefault(repository);
                // Git allows a branch in one worktree only, so the next project gets a branch that follows the same remote branch.
                for (let n = 1; !copy; n++) {
                    const branch = n === 1 ? base : base + "-" + n;
                    const {local,remote} = await branchState(repository.common,branch);
                    if (local !== undefined || (n > 1 && remote !== undefined) || places.exists(folders.place(repository.common,branch))) continue;
                    copy = {...await plan(request,project,repository,{base,branch,sharing:true}),upstream:"origin/" + base};
                }
            }
            await forgetLost(copy);
            const [work] = save([{copy,repository}]);
            await make([work]);
            return copyOf(work.copy.id)!.checkout!;
        });
    }
    async function sharedFolder(request: string, project: string, members: Member[]) {
        const repository = members[0].repository!;
        let member = sharedOf(members);
        if (!member) {
            if (repository.kind === "folder") throw new RepositoryError("no-shared","Only separate working copies of " + repository.name + " are connected. Connect its folder again, or work separately.");
            const id = await connectShared(request,project,checked(repository));
            member = observe(project).find(m => m.checkout.id === id)!;
        }
        usable(member);
        return member;
    }

    /** What Git still has of a folder that is gone. Undefined if that is nothing. A damaged repository cannot say it, and that
     *  must not keep the copy in the list: nothing is deleted there then. */
    async function registered(common: string, path: string, options: LookOptions): Promise<Seen | "unknown" | undefined> {
        try {
            const isRegistered = (await git.worktrees(common)).some(w => w.path === path);
            return isRegistered ? await folders.look(path,{...options,gone:common}) : undefined;
        } catch (error) {
            if (!(error instanceof RepositoryError)) throw error;
            return "unknown";
        }
    }
    async function examine(copy: Copy) {
        reachable(copy.path);
        const {common} = store.read().repositories.find(r => r.id === copy.repository)!;
        const planned = copy.state === "planned";
        const missing = !places.exists(copy.path);
        const link: GitLink = missing ? {kind:"none"} : git.link(copy.path);
        const now = missing ? undefined : places.identity(copy.path);
        // The identity is only known when a copy is complete. Until then its branch tells it from a folder of the user.
        const same = isSame(copy.identity,now);
        // Git deletes its own links before it is sure that all files can be deleted.
        const unlinked = link.kind === "none" || (link.kind === "broken" && link.reason === "source-missing");
        const remains = !missing && copy.state === "removing" && same && unlinked;
        const replaced = !missing && !remains && (link.kind === "none" || link.kind === "repository" || (planned
            ? link.kind === "worktree" && (await git.worktrees(link.common)).find(w => w.path === copy.path)?.branch !== copy.branch
            : !same));
        const readable = link.kind === "worktree" && !replaced;
        // Only a branch that goes with the copy can take commits along.
        const options = {...(copy.newBranch ? {branch:copy.branch} : {}),...(copy.checkout ? {checkout:{project:copy.project,id:copy.checkout}} : {})};
        // The folder went away after a removal had begun, so its registration still has to go.
        const left = missing && copy.state === "removing" && places.exists(common) ? await registered(common,copy.path,options) : undefined;
        const isUnknown = left === "unknown";
        const seen = left && !isUnknown ? left : await folders.look(copy.path,{links:readable ? link : undefined,...options});
        const {status} = seen;
        // Git calls everything in an unfinished checkout a change, so its files are compared one by one.
        const foreign = planned && readable ? await git.foreign(copy.path,status?.head ?? copy.start) : undefined;
        const files = foreign && [...foreign.changed,...foreign.added];
        const unfinished = planned && (making.has(copy.id) || (readable && git.preparing(link.directory)));
        const facts = {...seen.facts,missing,unfinished,replaced,remains,broken:link.kind === "broken" && !remains,
            // A removal that was interrupted has already deleted some files.
            changes:(files ? files.length : (copy.state === "removing" ? status?.edits : status?.changes) ?? 0) + seen.hidden.length,
            // The first commit of a copy that was never complete is not work of it.
            unpushed:planned && status?.head === copy.start ? 0 : seen.facts.unpushed};
        const branch = status?.branch ?? copy.branch;
        // Without the folder only the commit counts that was checked when the removal began.
        const checked = seen.newBranch ? status?.head ?? copy.last : undefined;
        // A branch does not go without the registration that uses it.
        const {end,deletion}: BranchCheck = isUnknown ? {end:"unknown"} : await folders.checkBranch(common,branch,copy.path,checked);
        return {...seen,facts,files,branch,branchEnd:end,deletion};
    }
    /** What the user should see before a copy is removed. */
    const inspect = async (copy: Copy) => report(copy,await examine(copy));
    function report(copy: Copy, seen: Awaited<ReturnType<typeof examine>>) {
        const {status,facts,files,branch,branchEnd} = seen;
        return {copy:copy.id,path:copy.path,branch,head:status?.head,base:copy.base,branchEnd,
            ...facts,files:[...files ?? [],...seen.hidden].slice(0,20),commits:seen.commits,
            ignored:seen.ignored.slice(0,200),ignoredCount:seen.ignored.length,tags:seen.tags,containers:seen.containers,contents:seen.contents,
            unlocated:seen.unlocated.map(({title,projectName}) => ({title,project:projectName})),
            submodules:seen.submodules,release:seen.release,objections:objections(facts)};
    }
    function ownCopy(project: string, id: string) {
        observe(project);
        const copy = copyOf(id);
        // Another window was faster.
        if (!copy) throw new RepositoryError("unknown-copy","This working copy was removed.");
        if (copy.project !== project) throw new RepositoryError("not-ours","CCC removes only working copies it made.");
        return copy;
    }
    /** From the first moment on, also while it waits for the lock, so that nobody takes the copy off the list meanwhile. */
    const clean = (copy: Copy, agreed: Agreed) => folders.removals.during(copy.path,() => cleanNow(copy,agreed));
    async function cleanNow(copy: Copy, agreed: Agreed) {
        // Waiting for the lock would remove the copy as soon as it is complete.
        if (making.has(copy.id)) throw stillMaking();
        const repository = store.read().repositories.find(r => r.id === copy.repository)!;
        const done = await guarded(repository,async (): Promise<{end?: BranchEnd; containers: LeftContainer[]}> => {
            // Waiting for the lock takes a while, and the user may have moved the folder meanwhile.
            observe(copy.project);
            const current = copyOf(copy.id);
            if (!current) return {containers:[]};
            const {path} = current;
            const connection = projects.located([path]).find(p => p.id === copy.project)?.checkouts.find(c => c.id === current.checkout);
            return folders.vacate(path,async () => {
                const seen = await examine(current), {state} = current;
                const {removal,refused} = folders.clear(repository.common,seen,agreed,
                    {unfinished:state === "planned",begun:state === "removing",deletion:seen.deletion});
                if (refused) throw new RepositoryError(refused.code,refused.message,report(current,seen));
                const {end,containers} = await folders.remove(removal);
                // The last connection of a project stays and shows that its folder is gone.
                if (connection) projects.release(copy.project,connection.id,connection.identity);
                store.update(records => { records.copies = records.copies.filter(c => c.id !== copy.id); });
                return {end:removal.deletion ? end : seen.branchEnd,containers};
            });
        });
        ports.changed(copy.project);
        const left = leftText(done.containers);
        return {removed:copy.path,branch:done.end,...(left === undefined ? {} : {left})};
    }

    return {
        /** Repeatable with the same request ID, also after the server ended half way. */
        prepare({requestId,project,repositories,offline}: {requestId: string; project: string; repositories: Wanted[]; offline?: boolean}) {
            const wanted = repositories.map(({repository,mode,base,branch}): Wanted => ({repository,mode,base,branch}));
            if (new Set(wanted.map(w => w.repository)).size !== wanted.length) throw new RepositoryError("invalid","List each repository once.");
            if (wanted.some(w => w.mode === "shared" && (w.base !== undefined || w.branch !== undefined)))
                throw new RepositoryError("invalid","A shared folder keeps its own branch. Use a fork to choose a base or a branch.");
            return operations.run(requestId,JSON.stringify(["repositories.prepare",project,wanted,...(offline ? ["offline"] : [])]),() => prepareAll(requestId,project,wanted,{offline}),again);
        },
        add({requestId,project,url}: {requestId: string; project: string; url: string}) {
            const {key} = parseRemote(url);
            projectOf(project);
            return operations.run(requestId,JSON.stringify(["repositories.add",project,key]),async () => {
                const {repository,fresh} = await original(url);
                return {repository:repository.id,name:repository.name,checkout:await connectShared(requestId,project,repository,fresh)};
            },again);
        },
        /** Repeatable. For all projects that use this original. */
        async readdress(project: string, id: string, url: string) {
            const repository = checked(membersOf(project,id)[0].repository!);
            if (repository.kind !== "managed") throw new RepositoryError("not-ours","CCC changes the address only of repositories it cloned. Change this one with Git.");
            await moveOrigin(repository,url);
            for (const {id:other} of projects.list(true)) if (observe(other).some(m => m.repository?.id === id)) ports.changed(other);
        },
        /** Where finished work of a copy is merged on this computer. If no folder has the branch, `create` adds one.
         *  Without it that is refused with the place, because the new folder keeps the user from switching to the branch elsewhere. */
        async target({requestId,project,checkout,create}: {requestId: string; project: string; checkout: string; create?: boolean}) {
            const members = observe(project);
            const member = members.find(m => m.checkout.id === checkout);
            const target = member?.copy && targetBranch(member.copy.base.ref);
            if (!member?.copy || member.copy.shared || !member.repository || !target || target === member.copy.branch)
                throw new RepositoryError("no-target","CCC does not know a branch that this work goes back to.");
            usable(member);
            const repository = checked(member.repository);
            for (const other of members) if (other !== member && other.repository?.id === repository.id && other.checkout.state === "ready" && other.link.kind !== "broken") {
                const {branch,upstream} = await git.status(other.checkout.path);
                if (branch === target || (repository.kind === "managed" && upstream === "origin/" + target)) return {checkout:other.checkout.id,branch,source:member.copy.branch};
            }
            if (!create) {
                await refuseUsedBranch(repository.common,target);
                const path = folders.place(repository.common,target);
                throw new RepositoryError("target-folder","No folder has the branch " + target + ". CCC can add " + path + " for it.",{branch:target,path});
            }
            const {checkouts:[made]} = await operations.run(requestId,JSON.stringify(["repositories.target",project,checkout,target]),
                () => prepareAll(requestId,project,[{repository:repository.id,mode:"fork",branch:target}],{offline:true,existing:true}),again);
            return {checkout:made.checkout,branch:target,source:member.copy.branch};
        },
        async inspect(project: string, copy: string) { return inspect(ownCopy(project,copy)); },
        /** Continues a copy whose preparation was interrupted. */
        async resume(project: string, id: string) {
            const copy = ownCopy(project,id);
            if (making.has(id)) throw stillMaking();
            const repository = store.read().repositories.find(r => r.id === copy.repository)!;
            await marked([copy],() => guarded(repository,async () => { const work = {copy,repository,did:{maker:folders.maker(repository.common)}}; await build(work); await connect(work); }));
            return {checkout:copyOf(id)!.checkout!};
        },
        /** The answer says what became of the branch. */
        clean({requestId,project,copy,head,contents,deletesBranch,missing}: {requestId: string; project: string; copy: string} & Agreed) {
            return operations.run(requestId,JSON.stringify(["repositories.clean",project,copy,head,contents,deletesBranch,missing]),
                async () => clean(ownCopy(project,copy),{head,contents,deletesBranch,missing}),
                // The copy is recorded until its removal is complete.
                async () => copyOf(copy) ? "not-done" : {result:{removed:"",branch:"unknown" as const}});
        },
        /** Only takes the copy off the list. The folder, its registration and its branch stay as they are, so nothing outside is asked
         *  and nothing outside can prevent it. Only a removal that still runs needs the record: without it nobody could finish one
         *  that breaks off. Repeatable. Answers what is left of the folder, or nothing if the copy was not in the list any more. */
        forget(project: string, id: string): {left?: "folder" | "rest" | "nothing"} {
            const copy = copyOf(id);
            if (!copy) return {};
            if (copy.project !== project) throw new RepositoryError("not-ours","This working copy belongs to another project.");
            if (making.has(id)) throw stillMaking();
            if (folders.removals.isRunning(copy.path))
                throw new RepositoryError("busy","This working copy is being removed right now. Wait until that has ended.");
            store.update(records => { records.copies = records.copies.filter(c => c.id !== id); });
            ports.changed(project);
            if (!places.isAway(copy.path) && !places.exists(copy.path)) return {left:"nothing"};
            return {left:copy.state === "removing" ? "rest" : "folder"};
        },
        /** Checks that the new folder really is the same repository. Never changes Git links. */
        async relink(project: string, checkout: string, path: string) {
            const member = observe(project).find(m => m.checkout.id === checkout);
            if (!member) throw new RepositoryError("unknown-checkout","Select a folder connected to this project.");
            const folder = places.canonical(path), link = git.link(folder);
            if (link.kind === "broken") throw new RepositoryError("links-broken","The Git links of this folder do not match its path. CCC does not change them. Run `git worktree repair` there, then connect it again.");
            const {head,root} = store.read().members[checkout] ?? {};
            // The latest commit may exist nowhere else, for example if the lost folder had it and this is a new clone.
            const isKnown = async () => {
                const known = [head,root].filter(commit => commit !== undefined);
                for (const commit of known) if (await git.contains(folder,commit)) return true;
                return !known.length;
            };
            const movedFolderCopy = !!member.copy && member.repository?.kind === "folder" && !places.exists(member.repository.common) && isCopy(member.copy,folder,link);
            if (member.repository && (link.kind === "none" || !await isKnown() || (member.copy && link.common !== member.repository.common && !movedFolderCopy)))
                throw new RepositoryError("different-repository","This folder does not belong to the same repository. Disconnect the old one and connect this one instead.");
            projects.relink(project,checkout,folder);
            observe(project);
            ports.changed(project);
            return {checkout};
        },
        list(project: string) {
            const groups = new Map<string,{id: string; name: string; checkouts: string[]}>();
            for (const {repository,checkout} of observe(project)) if (repository) {
                const group = groups.get(repository.id) ?? {id:repository.id,name:repository.name,checkouts:[]};
                group.checkouts.push(checkout.id);
                groups.set(repository.id,group);
            }
            return [...groups.values()];
        },
        /** The same list with the real state of each folder. */
        async overview(project: string) {
            const members = observe(project), busy = await ports.busy(project);
            const heads: Record<string,string> = {}, roots: Record<string,string> = {}, {members:before} = store.read();
            const folders = await Promise.all(members.map(async ({checkout,link,repository,copy}) => {
                const common = {checkout:checkout.id,path:checkout.path,state:checkout.state,repository:repository?.id,links:link.kind === "broken" ? link.reason : undefined,
                    inside:checkout.state === "ready" && link.kind === "none" ? git.enclosing(checkout.path) : undefined,
                    sessions:busy.filter(c => c === checkout.id).length,copy:copy?.id,base:copy?.base,target:copy && !copy.shared && copy.branch !== targetBranch(copy.base.ref) ? targetBranch(copy.base.ref) : undefined};
                if (checkout.state !== "ready" || link.kind === "none" || link.kind === "broken") return common;
                try {
                    const status = await git.status(checkout.path);
                    if (status.head) heads[checkout.id] = status.head;
                    // Once, because Git reads the whole history for it.
                    const root = status.head && before[checkout.id] && !before[checkout.id].root ? await git.firstCommit(checkout.path).catch(() => undefined) : undefined;
                    if (root) roots[checkout.id] = root;
                    return {...common,...status,operation:git.operation(link.directory),emptySubmodules:await git.emptySubmodules(checkout.path)};
                } catch { return {...common,unreadable:true}; }
            }));
            // The latest one, because an older commit goes when the user rewrites the history. It shows later that a moved folder is this repository.
            const {members:noted} = store.read();
            if (Object.keys(roots).length || Object.entries(heads).some(([id,head]) => noted[id] && noted[id].head !== head)) store.update(records => {
                for (const [id,head] of Object.entries(heads)) if (records.members[id]) Object.assign(records.members[id],{head},roots[id] && {root:roots[id]});
            });
            const {repositories,copies} = store.read();
            const connected = new Set(members.map(m => m.checkout.id));
            return {folders,repositories:repositories.filter(r => members.some(m => m.repository?.id === r.id)).map(({id,kind,name,url}) => ({id,kind,name,url})),
                /** Made by CCC, but interrupted or disconnected. */
                others:copies.filter(c => c.project === project && !connected.has(c.checkout ?? "")).map(c => ({copy:c.id,path:c.path,branch:c.branch,state:c.state,...(places.isAway(c.path) ? {missing:false,away:true} : {missing:!places.exists(c.path)}),
                    /** CCC works on it right now, so there is nothing to continue. */
                    ...(making.has(c.id) ? {making:true} : {})}))};
        },
    };
}
export type Repositories = ReturnType<typeof createRepositories>;
