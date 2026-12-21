import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseStatus, preview, type Change } from "../domain/status.js";

const diffBytes = 128 * 1024;
const statusBytes = 512 * 1024;

// Only inspect the checkout served by this coordinator. Do not follow ambient
// GIT_DIR/INDEX_FILE overrides, refresh the index, or start a pager/fsmonitor.
function git(cwd:string, args:string[], limit:number) {
    return new Promise<{text:string; truncated:boolean}>((ok, fail)=>{
        const { PATH, HOME, USERPROFILE, SystemRoot, WINDIR, PATHEXT } = process.env;
        const child = spawn("git", [
            "--no-optional-locks", "--no-pager", "--literal-pathspecs",
            "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
            "-c", "core.quotePath=false", ...args
        ], {
            cwd, shell:false, windowsHide:true, stdio:["ignore","pipe","ignore"],
            env:{PATH,HOME,USERPROFILE,SystemRoot,WINDIR,PATHEXT, LC_ALL:"C",
                GIT_CEILING_DIRECTORIES:dirname(cwd), GIT_TERMINAL_PROMPT:"0",
                GIT_ALLOW_PROTOCOL:"", GIT_NO_LAZY_FETCH:"1"}
        });
        const chunks: Buffer[] = [];
        let size = 0, truncated = false, timeout = false;
        const timer = setTimeout(()=>{timeout = true; child.kill("SIGKILL");}, 8000);
        child.stdout.on("data",(chunk:Buffer)=>{
            if (truncated) return;
            const bytes = chunk.subarray(0,limit-size);
            size += bytes.length;
            chunks.push(bytes);
            if (chunk.length > bytes.length) {
                truncated = true;
                child.kill("SIGKILL");
            }
        });
        child.once("error",error=>{clearTimeout(timer); fail(error);});
        child.once("close",code=>{
            clearTimeout(timer);
            if (timeout || (code !== 0 && !truncated)) return fail(Error("Unable to inspect working copy"));
            ok({text:Buffer.concat(chunks,size).toString("utf8"), truncated});
        });
    });
}

export async function status(root:string) {
    const cwd = await realpath(root);
    const marker = await lstat(join(cwd,".git"));
    if (!(marker.isFile() || marker.isDirectory())) throw Error("Choose a working tree root");
    const result = await git(cwd,["status","--porcelain=v1","-z","--branch","--no-renames",
        "--untracked-files=all","--ignore-submodules=all"],statusBytes);
    return {cwd,...parseStatus(result.text,result.truncated)};
}

async function untracked(cwd:string, path:string) {
    const full = resolve(cwd,path);
    // Reject symlinks in ancestors and the final component. Never open a
    // device, pipe, directory, or linked file as an untracked text preview.
    const local = relative(cwd,full);
    if (!local || isAbsolute(local) || local === ".." || local.startsWith(".." + sep) ||
        relative(dirname(full),await realpath(dirname(full))) !== "" ||
        relative(full,await realpath(full)) !== "") throw Error("Invalid preview path");
    const before = await lstat(full);
    if (!before.isFile() || before.nlink !== 1) throw Error("Expected an ordinary file");
    const file = await open(full,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino) throw Error("File was replaced");
        const buffer = Buffer.alloc(diffBytes+1);
        const {bytesRead} = await file.read(buffer,0,buffer.length,0);
        return preview(buffer.subarray(0,Math.min(bytesRead,diffBytes)).toString("utf8"), bytesRead > diffBytes, true);
    } finally { await file.close(); }
}

export async function diff(cwd:string, change:Change) {
    if (change.layer === "untracked") return untracked(cwd,change.path);
    const args = ["diff","--no-ext-diff","--no-textconv","--no-color","--no-renames","--ignore-submodules=all"];
    if (change.layer === "staged") args.push("--cached");
    const result = await git(cwd,[...args,"--",change.path],diffBytes);
    return preview(result.text,result.truncated);
}
