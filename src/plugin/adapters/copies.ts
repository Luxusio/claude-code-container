import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { readBelow, readTree as readFiles, UnsafeFile } from "@ccc/safe-files";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { isHeldOpen, renamePatiently } from "../../server/adapters/patient-rename.js";
import { checkFiles, checkPath, PluginError, isPrivateFolder, isPrivatePath, limits, listing, formerFile, missingManifest, pluginFile, withoutPrivate, type SourceFile } from "../domain/index.js";
import type { Copies } from "../ports/index.js";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
export function revisionOf(files: readonly SourceFile[]) {
    checkFiles(files.map(f => ({path:f.path,size:f.bytes.length})));
    return sha256(listing(files.map(f => ({path:f.path,sha256:sha256(f.bytes)}))));
}

/** Reads every regular file. A link could point anywhere and change later, so it is refused. */
async function readTree(root: string, skip: (path: string, directory: boolean) => boolean): Promise<SourceFile[]> {
    const files: SourceFile[] = [];
    let left = limits.bytes, now = "";
    const unsafe = () => new PluginError("package-unsafe","링크나 특수 파일은 사용할 수 없습니다: " + now);
    try {
        await readFiles(root,"",({path,kind}) => {
            now = path;
            if (skip(path,kind === "folder")) return undefined;
            if (kind === "other") throw unsafe();
            if (kind === "file" && files.length >= limits.files) checkFiles([{path,size:Infinity}]);
            return left;
        },(path,bytes) => {
            left -= bytes.length;
            files.push({path:path.normalize("NFC"),bytes});
        });
    } catch (error) {
        if (!(error instanceof UnsafeFile)) throw error;
        if (error.trouble === "large") checkFiles([{path:now,size:Infinity}]);
        throw unsafe();
    }
    return files;
}

/** The system refused to read a file. Any other exception is an error in this code. */
const isSystem = (error: unknown): error is NodeJS.ErrnoException => typeof (error as NodeJS.ErrnoException | undefined)?.syscall === "string";
const isAbsent = (error: unknown) => isSystem(error) && ["ENOENT","ENOTDIR"].includes(error.code!);
/** Only reading a source can fail like this. The same error in the folder of CCC is one of CCC. */
function unreadable(root: string, error: unknown): unknown {
    if (!isSystem(error)) return error;
    const inside = error.path && (process.platform === "win32" ? error.path.toLowerCase().startsWith((root + sep).toLowerCase()) : error.path.startsWith(root + sep))
        ? ": " + relative(root,error.path).split(sep).join("/") : "";
    return new PluginError("folder-unreadable",
        "플러그인 폴더를 읽지 못했습니다 (" + error.code + ")" + inside + ". 폴더와 권한을 확인한 뒤 다시 시도하세요.");
}
/** Version control data and command links of packages. */
export const isLeftOut = (path: string) => /(^|\/)(\.git|\.DS_Store|node_modules\/\.bin|node_modules\/\.cache)(\/|$)/i.test(path);
/** What a source offers for a copy, and which private files were left out. */
export interface Content { files: SourceFile[]; omitted: string[] }
/** A folder the user connected. Version control data, command links of packages and private files are not part of it. */
export async function readFolder(path: string): Promise<Content & {path: string}> {
    if (!isAbsolute(path)) throw new PluginError("folder-invalid","폴더의 전체 경로를 입력하세요.");
    let root;
    try {
        root = await realpath(path);
        // Checked first, so a wrong choice such as the home folder is never read.
        if (!lstatSync(join(root,pluginFile)).isFile()) throw new Error();
    } catch (error) {
        if (isSystem(error) && !isAbsent(error)) throw unreadable(root ?? path,error);
        if (root === undefined) throw new PluginError("folder-invalid","이 경로에 폴더가 없습니다. 옮기거나 이름을 바꾸지 않았는지 확인하세요.");
        throw new PluginError("folder-invalid","이 폴더에 " + missingManifest(existsSync(join(root,formerFile))));
    }
    const named: string[] = [];
    const all = await readTree(root,(p,directory) => {
        if (isLeftOut(p)) return true;
        // Not even read.
        const hidden = directory ? isPrivateFolder(p) : isPrivatePath(p);
        if (hidden) named.push(directory ? p + "/" : p);
        return hidden;
    }).catch((error: unknown) => { throw unreadable(root,error); });
    const {files,omitted} = withoutPrivate(all);
    return {path:root,files,omitted:[...named,...omitted].sort()};
}

/** A server may name any of the files as its program, so each one can be executed. */
const copied = 0o500;
/** Writes the files of a plugin below a new folder. Every copy that something runs from is made here. */
export async function writeCopy(directory: string, files: readonly SourceFile[]) {
    for (const {path,bytes} of files) {
        const file = join(directory,...path.split("/"));
        await mkdir(dirname(file),{recursive:true,mode:0o700});
        await writeFile(file,bytes,{mode:copied,flag:"wx"});
    }
}
/** Copies of an earlier CCC lack the right to execute. */
async function allowExecution(directory: string, files: readonly SourceFile[]) {
    if (process.platform === "win32") return;
    for (const {path} of files) {
        const file = join(directory,...path.split("/"));
        if (!((await lstat(file)).mode & 0o100)) await chmod(file,copied);
    }
}

const root = () => join(featureDirectory("plugins"),"copies");
const folder = (plugin: string, revision = "") => join(root(),plugin,revision);

/** Working folder of `main`. Shared by all versions, so that a copy stays as it was installed. The servers keep their data for each space. */
const dataFolder = (plugin: string) => join(featureDirectory("plugins"),"main",plugin);

/** Nothing if there is no such folder. */
const namesIn = (path: string) => readdir(path).catch((error: unknown) => { if (isAbsent(error)) return []; throw error; });
/** Private copies. The name is the hash of the content, checked again before each start. */
export const copies: Copies & {directory: typeof folder; verify(plugin: string, revision: string): Promise<SourceFile[]>; data: typeof dataFolder; prepareData(plugin: string): Promise<void>; revisions(plugin: string): Promise<string[]>;
    hashes(plugin: string, revision: string): Promise<{path: string; sha256: string}[]>} = {
    directory:folder,
    data:dataFolder,
    revisions:plugin => namesIn(folder(plugin)),
    async prepareData(plugin) { await mkdir(dataFolder(plugin),{recursive:true,mode:0o700}); },
    async save(plugin,files) {
        const revision = revisionOf(files), target = folder(plugin,revision);
        try { await copies.verify(plugin,revision); return revision; } catch { /* absent or damaged: write it again */ }
        const temporary = join(root(),".new-" + randomUUID());
        try {
            await writeCopy(temporary,files);
            await mkdir(folder(plugin),{recursive:true,mode:0o700});
            try {
                await rm(target,{recursive:true,force:true,maxRetries:9,retryDelay:100});
                await renamePatiently(temporary,target);
            } catch (error) {
                if (!isHeldOpen(error)) throw error;
                throw new PluginError("files-open","다른 프로그램이 플러그인 파일을 사용하고 있어 저장하지 못했습니다. 이 플러그인을 쓰는 프로그램을 닫고 다시 시도하세요.");
            }
        } finally { await rm(temporary,{recursive:true,force:true}); }
        return revision;
    },
    async verify(plugin,revision) {
        let files;
        try { files = await readTree(folder(plugin,revision),() => false); }
        catch (error) {
            // A copy that cannot be read is not known to differ. A link or a missing file in it is a difference.
            if (!(error instanceof PluginError) && !isAbsent(error)) throw error;
        }
        if (!files || revisionOf(files) !== revision)
            throw new PluginError("integrity","저장된 사본이 설치할 때와 다릅니다. 실행하지 않았습니다. 플러그인이 자기 코드 폴더에 파일을 썼을 수도 있습니다. 다른 버전으로 되돌리거나 다시 불러오세요.");
        await allowExecution(folder(plugin,revision),files);
        return files;
    },
    async hashes(plugin,revision) { return (await copies.verify(plugin,revision)).map(({path,bytes}) => ({path,sha256:sha256(bytes)})); },
    async remove(plugin,revision) {
        await rm(folder(plugin,revision),{recursive:true,force:true});
        if (revision !== undefined) return;
        await rm(dataFolder(plugin),{recursive:true,force:true});
        const spaces = join(featureDirectory("plugins"),"data");
        for (const space of await namesIn(spaces)) await rm(join(spaces,space,plugin),{recursive:true,force:true});
    },
};

/** An offline package is one JSON file: readable, without links, and every file has its own hash. */
const packageFormat = z.strictObject({format:z.literal("ccc-plugin"),version:z.literal(1),revision:z.string().regex(/^[a-f0-9]{64}$/),
    files:z.array(z.strictObject({path:z.string(),sha256:z.string().regex(/^[a-f0-9]{64}$/),content:z.base64()})).min(1).max(limits.files)});
export const packageLimit = 12 * 1024 * 1024;
/** `files`: those of a copy, which holds no private ones. */
export function encodePackage(files: readonly SourceFile[]): string {
    const text = JSON.stringify({format:"ccc-plugin",version:1,revision:revisionOf(files),
        files:[...files].map(({path,bytes}) => ({path,sha256:sha256(bytes),content:Buffer.from(bytes).toString("base64")}))});
    if (Buffer.byteLength(text,"utf8") > packageLimit) throw new PluginError("package-too-large","패키지 파일은 12MB까지 만들 수 있습니다.");
    return text;
}
export function decodePackage(text: string): Content {
    if (Buffer.byteLength(text,"utf8") > packageLimit) throw new PluginError("package-too-large","패키지 파일은 12MB까지 설치할 수 있습니다.");
    let value;
    try { value = packageFormat.parse(JSON.parse(text)); }
    catch { throw new PluginError("package-invalid","CCC 플러그인 패키지 파일이 아니거나 손상되었습니다."); }
    const files = value.files.map(({path,sha256:expected,content}) => {
        checkPath(path);
        const bytes = Buffer.from(content,"base64");
        if (sha256(bytes) !== expected) throw new PluginError("integrity","패키지의 파일 내용이 기록된 해시와 다릅니다: " + path + ". 파일을 다시 받으세요.");
        return {path,bytes};
    });
    if (revisionOf(files) !== value.revision) throw new PluginError("integrity","패키지의 파일 목록이 기록된 해시와 다릅니다. 파일을 다시 받으세요.");
    // Somebody may have made it by hand. Checked as a whole first.
    return withoutPrivate(files);
}

export async function readCopy(plugin: string, revision: string, path: string) {
    checkPath(path);
    return readBelow(folder(plugin,revision),path,limits.bytes).toString("utf8");
}
