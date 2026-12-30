import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, normalize } from "node:path";
import { z } from "zod";
import { fileStamp } from "../../file-identity.js";
import { ServerError } from "../../server/adapters/errors.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import { behind, inFolders, inPath as filesInPath, namesOf } from "../../server/adapters/program.js";
import { terminalEnvironment } from "../../terminal/adapters/shell.js";
import { createFinder, type Ports } from "../application/finder.js";
import { officialFolder } from "./official.js";
import { commandOf, tools, versionIn, type Program, type Search, type Tool } from "../domain/index.js";

const windows = process.platform === "win32";
/** Belongs to this computer, so it is not in the settings that the user takes to another one. */
const choices = jsonStore<{files: Partial<Record<Tool,string>>}>({file:"tools/chosen.json",version:1,initial:() => ({files:{}}),
    schema:z.strictObject({files:z.partialRecord(z.enum(tools),z.string().min(1).max(4096))})});
export function choose(tool: Tool, file: string | undefined) {
    choices.update(content => { if (file === undefined) delete content.files[tool]; else content.files[tool] = file; });
    localTools.forget(tool);
}

/** Why the system did not even start it. */
const notStarted: Partial<Record<string,string>> = {EACCES:"실행 권한이 없습니다.",EPERM:"실행 권한이 없습니다.",ENOENT:"이 파일을 실행하는 데 필요한 프로그램이 없습니다.",ENOEXEC:"이 컴퓨터에서 실행할 수 있는 파일이 아닙니다.",EISDIR:"파일이 아니라 폴더입니다. 실행할 프로그램 파일을 고르세요."};
class OutputError extends Error {}
/** Runs to its end and gives what it wrote. */
function output({file,args}: Program, more: string[], folder: string, patience: number) {
    return new Promise<string>((done,failed) => {
        const cwd = existsSync(folder) ? folder : homedir();
        const child = execFile(file,[...args,...more],{cwd,env:terminalEnvironment(cwd),timeout:patience,killSignal:"SIGKILL",windowsHide:true,maxBuffer:1024 * 1024},(error,out,wrong) => {
            if (!error) return void done(out);
            const said = wrong.trim().split(/\r?\n/)[0].slice(0,300);
            failed(new OutputError(error.killed ? patience / 1000 + "초 안에 답하지 않았습니다." : said || (typeof error.code === "number" ? "종료 코드 " + error.code + "번으로 끝났습니다." : notStarted[error.code ?? ""] ?? (error.code ? "실행하지 못했습니다 (" + error.code + ")." : "실행하지 못했습니다."))));
        });
        // Whoever waits for an input gets none.
        child.stdin?.end();
    });
}
const inPath = (command: string, env: Record<string,string>) => filesInPath(command,env,windows);

/** npm installs a script that asks PATH for Node.js. A version manager has both, but neither in PATH. */
function withNode(file: string): Program | undefined {
    const found = behind(file);
    if (windows || !found || found.args.length) return found;
    let start: string;
    try {
        const open = openSync(file,"r"), bytes = Buffer.alloc(200);
        try { start = bytes.toString("latin1",0,readSync(open,bytes)); } finally { closeSync(open); }
    } catch { return found; } // Starting it says why.
    const flags = /^#! ?\/usr\/bin\/env(?: -S)? node((?: -\S+)*)[ \r]*\n/.exec(start)?.[1];
    const env = terminalEnvironment(homedir());
    if (flags === undefined || inPath("node",env).length) return found;
    // The one that npm installed it with lies beside it. Otherwise the one that runs CCC, as with a command file on Windows.
    return {file:inFolders("node",env,windows,[dirname(file)])[0] ?? process.execPath,args:[...flags.split(" ").filter(Boolean),file]};
}

/** Version managers put their programs into PATH only in a shell that loads their profile, and choose by folder. Each is asked by its own command. */
const managers: {command: string; ask(command: string): string[]}[] = [{command:"mise",ask:command => ["which",command]}];
async function askManager({command,ask}: typeof managers[number], wanted: string, folder: string) {
    const env = terminalEnvironment(folder), [manager] = inPath(command,env), program = manager === undefined ? undefined : behind(manager);
    if (!program) return {where:"",files:[]};
    const where = [command,...ask(wanted)].join(" ");
    try {
        const said = (await output(program,ask(wanted),folder,10_000)).trim().split(/\r?\n/)[0], named = said && normalize(said);
        // On Windows it names the file without its ending.
        return {where,files:named ? extname(named) || !windows ? [named] : namesOf(named,env,true).filter(f => existsSync(f)) : []};
    } catch (error) { return {where,files:[],why:error instanceof OutputError ? error.message : "버전 관리자에 묻지 못했습니다."}; }
}
const places: Ports["places"] = [
    {source:"path",ask:async (tool,folder) => ({where:"PATH",files:inPath(commandOf(tool),terminalEnvironment(folder))})},
    ...managers.map((manager): Ports["places"][number] => ({source:"manager",ask:(tool,folder) => askManager(manager,commandOf(tool),folder)})),
    {source:"official",async ask(tool,folder) {
        const env = terminalEnvironment(folder), at = officialFolder(tool,homedir(),env,windows);
        return at === undefined ? {where:"",files:[]} : {where:join(at,commandOf(tool)),files:inFolders(commandOf(tool),env,windows,[at])};
    }},
];

export const localTools = createFinder({places,behind:withNode,home:homedir(),
    chosen(tool) { try { return choices.read().files[tool]; } catch { return undefined; } },
    identity(file) { try { const s = statSync(file,{bigint:true}); return s.isFile() ? s.dev + "." + fileStamp(s) : undefined; } catch { return undefined; } },
    isDirectory(file) { try { return statSync(file).isDirectory(); } catch { return false; } },
    // The stand-ins of tests are no real tools, and note every start.
    version:async (program,folder) => process.env.CCC_PROGRAM_FOLDERS === "given" ? undefined : versionIn(await output(program,["--version"],folder,15_000))});

/** Who gives npm to a shell in the folder of the user. Some makers offer their tool only there. */
export async function npmBy(): Promise<"path" | "mise" | null> {
    if (inPath("npm",terminalEnvironment(homedir())).length) return "path";
    return (await askManager(managers[0],"npm",homedir())).files.length ? "mise" : null;
}

/** What starts a tool in a folder. Refuses before a session exists, and says where CCC looked. */
export async function startOf(tool: Tool, folder: string): Promise<Program> {
    const {found,looked} = await localTools.find(tool,folder);
    if (!found) throw notFound({tool,looked});
    return {file:found.file,args:found.args};
}
export const notFound = ({tool,looked}: Search) => new ServerError("runtime-missing",commandOf(tool) + (looked.some(l => l.problem === "broken") ? " does not run on this computer." : " is not installed on this computer."),{tool,looked});
