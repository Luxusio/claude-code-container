import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { ask, missing, type Args } from "../../git/adapters/process.js";
import { checkFiles, ExtensionError, isPrivatePath, limits, withoutPrivate, type SourceFile } from "../domain/index.js";

/** The signal of a request ends earlier. */
const maximum = 30 * 60000;
/** Kept in the state and shown, so an address with a password or token is refused. */
export function checkRepository(url: string, ref?: string) {
    const scp = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s\\]+$/.test(url);
    let parsed;
    try { parsed = new URL(url); } catch { /* may be user@host:path */ }
    const ok = scp || (parsed && ["https:","http:","ssh:"].includes(parsed.protocol) && parsed.hostname && !parsed.hostname.startsWith("-") && !parsed.password && (parsed.protocol === "ssh:" || !parsed.username));
    if (!ok || url.length > 1000 || /[\u0000-\u0020\u007f]/.test(url)) throw new ExtensionError("repository-invalid","https, http 또는 ssh 저장소 주소를 입력하세요. 비밀번호나 토큰은 주소에 넣지 않습니다.");
    if (ref !== undefined && (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(ref) || ref.includes("..") || ref.endsWith(".lock"))) throw new ExtensionError("repository-invalid","브랜치나 태그 이름을 확인하세요.");
}

// The user's own Git settings stay in use, because they hold the login for company servers. Nothing else may run or change.
const config = ["core.hooksPath=" + devNull,"fetch.fsckObjects=true","fetch.recurseSubmodules=false","submodule.recurse=false","fetch.writeCommitGraph=false","fetch.unpackLimit=1"];
async function git(cwd: string, args: Args, input: string | undefined, limit: number, signal: AbortSignal) {
    const own = Object.fromEntries(Object.keys(process.env).filter(name => name.startsWith("CCC_")).map(name => [name,undefined]));
    const env = {...own,GIT_ALLOW_PROTOCOL:"https:http:ssh",GIT_LFS_SKIP_SMUDGE:"1"};
    const {code,out,err,stopped} = await ask(args,{cwd,config,input,limit,signal,timeout:maximum,env})
        // The system reports a missing working folder in the same way. That one belongs to CCC.
        .catch(error => {
            if (missing(error) && existsSync(cwd)) throw new ExtensionError("git-missing","이 컴퓨터에 Git이 설치되어 있지 않습니다.");
            throw error;
        });
    if (stopped === "size") throw new ExtensionError("package-too-large","저장소의 파일이 너무 큽니다.");
    if (stopped) throw signal.reason instanceof ExtensionError ? signal.reason : new ExtensionError("timeout","저장소에서 제시간에 응답이 오지 않았습니다.");
    if (code === 0) return out;
    const line = err.split("\n").filter(l => /^(fatal|error|ssh|remote):/i.test(l)).at(-1) ?? "";
    throw new ExtensionError("git-failed","저장소를 읽지 못했습니다. 주소와 접근 권한을 확인하세요. " + line.slice(0,300));
}

async function packed(directory: string) {
    const folder = join(directory,"objects","pack");
    const sizes = await Promise.all((await readdir(folder)).map(async name => (await stat(join(folder,name)).catch(() => undefined))?.size ?? 0));
    return sizes.reduce((sum,size) => sum + size,0);
}
/** Fetches one commit into a temporary bare repository and reads its files straight from there.
 *  Nothing is checked out, so no hook, filter, submodule or LFS command of the repository can run. */
export async function readRepository(url: string, ref?: string, cancelled?: AbortSignal, timeout = 120000):
    Promise<{files: SourceFile[]; omitted: string[]; commit: string}> {
    checkRepository(url,ref);
    const directory = await mkdtemp(join(tmpdir(),"ccc-extension-"));
    const large = new AbortController(), signal = AbortSignal.any([AbortSignal.timeout(timeout),large.signal,...(cancelled ? [cancelled] : [])]);
    // Git itself has no limit for a fetch. The files are compressed in there, so this much cannot fit anyway.
    const size = setInterval(() => void packed(directory).then(bytes => {
        if (bytes > limits.bytes + 5 * 1024 * 1024) large.abort(new ExtensionError("package-too-large","저장소의 파일이 너무 큽니다. 20MB까지 설치할 수 있습니다."));
    }).catch(() => undefined /* not there yet */),50);
    const run = (args: Args, input?: string, most = 4 * 1024 * 1024) => git(directory,args,input,most,signal);
    try {
        await run(["init","--quiet","--bare","--template=","."]);
        await run(["fetch","--quiet","--depth=1","--no-tags","--end-of-options",url,ref ?? "HEAD"]);
        clearInterval(size);
        const commit = (await run(["rev-parse","--verify","FETCH_HEAD^{commit}"])).toString("utf8").trim();
        const all = (await run(["ls-tree","-r","-z","-l","--full-tree",commit])).toString("utf8").split("\0").filter(Boolean).map(line => {
            const found = /^(\d{6}) (\w+) ([a-f0-9]+) +(\d+|-)\t([\s\S]+)$/.exec(line);
            if (!found || !["100644","100755"].includes(found[1])) throw new ExtensionError("package-unsafe","링크나 서브모듈은 설치할 수 없습니다: " + (found?.[5] ?? "").slice(0,120));
            return {object:found[3],size:Number(found[4]),path:found[5]};
        });
        const entries = all.filter(e => !isPrivatePath(e.path)), named = all.filter(e => isPrivatePath(e.path)).map(e => e.path);
        checkFiles(entries);
        const data = await run(["cat-file","--batch"],entries.map(e => e.object + "\n").join(""),limits.bytes + entries.length * 200 + 1);
        let at = 0;
        const read = entries.map(({object,size,path}) => {
            const start = data.indexOf(10,at) + 1;
            if (data.subarray(at,start).toString("utf8") !== object + " blob " + size + "\n") throw new ExtensionError("git-failed","저장소의 파일을 읽지 못했습니다: " + path);
            at = start + size + 1;
            return {path,bytes:data.subarray(start,start + size)};
        });
        const {files,omitted} = withoutPrivate(read);
        return {files,omitted:[...named,...omitted].sort(),commit};
    } finally { clearInterval(size); await rm(directory,{recursive:true,force:true}); }
}
