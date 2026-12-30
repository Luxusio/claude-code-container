import { tools, type Found, type Looked, type Program, type Search, type Source, type Tool } from "../domain/index.js";

/** What one place answers: the files with this command there, the first one first. */
export interface Answer { where: string; files: string[]; /** The place itself could not be asked. */ why?: string }
export interface Ports {
    /** The file that the user named for a tool. */
    chosen(tool: Tool): string | undefined;
    /** Asked one after the other, only as far as needed. `folder`: where the session works. */
    places: {source: Exclude<Source,"chosen">; ask(tool: Tool, folder: string): Promise<Answer>}[];
    /** What really runs behind a file, such as the program behind a command file of npm. Undefined: CCC cannot start it. */
    behind(file: string): Program | undefined;
    /** Changes whenever the file does. Undefined: it is gone. */
    identity(file: string): string | undefined;
    /** Whether the path exists as a directory rather than an executable file. */
    isDirectory?(file: string): boolean;
    /** Starts it once and waits for the end. Throws with the reason if it does not run. */
    version(program: Program, folder: string): Promise<string | undefined>;
    home: string;
}

/** The one way in which CCC finds an AI tool of this computer. Whoever starts one, says that one is missing or shows where it is asks here. */
export function createFinder({chosen,places,behind,identity,isDirectory,version,home}: Ports) {
    /** Programs that ran, until their file changes. A failure is never kept: the next look may find it repaired. */
    const ran = new Map<string,{identity: string; found: Omit<Found,"source">}>(), looking = new Map<string,Promise<Search>>();
    let last: Search[] | undefined, generation = 0, lastAt = 0;

    async function tried(file: string, folder: string): Promise<{found: Omit<Found,"source">} | {why?: string}> {
        const now = identity(file), key = file + "\0" + folder, known = ran.get(key);
        if (now === undefined) return isDirectory?.(file) ? {why:"파일이 아니라 폴더입니다. 실행할 프로그램 파일을 고르세요."} : {};
        if (known?.identity === now) return known;
        try {
            const program = behind(file);
            if (!program) return {why:"CCC가 시작할 수 없는 명령 파일입니다."};
            const said = await version(program,folder), found = {...program,path:file,...(said === undefined ? {} : {version:said})};
            if (ran.size > 200) ran.clear();
            ran.set(key,{identity:now,found});
            return {found};
        } catch (error) { return {why:error instanceof Error ? error.message : String(error)}; }
    }
    async function look(tool: Tool, folder: string): Promise<Search> {
        const looked: Looked[] = [], own = chosen(tool), seen = new Set<string>();
        const all: {source: Source; ask(tool: Tool, folder: string): Promise<Answer>}[] = own === undefined ? places : [{source:"chosen",ask:() => Promise.resolve({where:own,files:[own]})}];
        for (const {source,ask} of all) {
            const {where,files,why} = await ask(tool,folder).catch((error: unknown): Answer => ({where:"",files:[],why:error instanceof Error ? error.message : String(error)}));
            let broken = false;
            for (const file of files.filter(f => !seen.has(f))) {
                seen.add(file);
                const result = await tried(file,folder);
                if ("found" in result) return {tool,found:{...result.found,source},looked};
                if (result.why === undefined) continue;
                broken = true;
                looked.push({source,where:file,problem:"broken",why:result.why});
            }
            if (!broken && where) looked.push({source,where,problem:"absent",...(why ? {why} : {})});
        }
        return {tool,looked};
    }
    /** Always looks again, so a tool that was installed, updated or removed meanwhile is noticed. Two that ask at once share one look. */
    function find(tool: Tool, folder = home): Promise<Search> {
        const key = tool + "\0" + folder, going = looking.get(key);
        if (going) return going;
        const task = look(tool,folder).finally(() => { if (looking.get(key) === task) looking.delete(key); });
        looking.set(key,task);
        return task;
    }
    /** Drops in-flight searches for `tool` and prevents older `all()` snapshots from replacing newer state. */
    function forget(tool: Tool) {
        lastAt = ++generation;
        const prefix = tool + "\0";
        for (const key of [...looking.keys()]) if (key.startsWith(prefix)) looking.delete(key);
    }
    return {
        find,
        forget,
        /** All tools as they are now, for the folder of the user. `changed`: another tool is missing or there than at the last look. */
        async all(): Promise<{all: Search[]; changed: boolean}> {
            const started = ++generation;
            const all = await Promise.all(tools.map(tool => find(tool))), stamp = (list: Search[]) => list.map(s => s.found?.path ?? "").join("\0");
            if (started < lastAt) return {all,changed:false};
            const before = last;
            last = all;
            lastAt = started;
            return {all,changed:before !== undefined && stamp(before) !== stamp(all)};
        },
        /** Those that the last look did not find. Nobody has looked yet: none, because a wrong word about a missing tool is worse than a late one. */
        missing:() => (last ?? []).filter(s => !s.found).map(s => s.tool),
        /** Whether a file that the user names can be used at all. */
        try:(file: string) => tried(file,home),
    };
}
export type Finder = ReturnType<typeof createFinder>;
