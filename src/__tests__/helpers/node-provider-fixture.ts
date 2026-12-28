import childProcess, { type SpawnOptions, type SpawnSyncOptions } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";

/** Only the fixtures are found, and on Windows the programs of the system. There they have no ending, which PATHEXT allows. */
const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const systemFolders = process.platform === "win32" ? [system32, join(system32, "WindowsPowerShell", "v1.0")] : [];

/** Windows has no `ps`. A test that lets a program run there as if on a Mac puts this one beside its other fixtures. */
export const macProcessListFixture = `#!${process.execPath}
const pid = Number(process.argv[process.argv.indexOf('-p') + 1]);
try { process.kill(pid, 0); } catch { process.exit(1); }
console.log(process.argv.includes('stat=') ? 'S' : 'Mon Dec 28 00:00:00 2026 fixture program ' + pid);
`;

/** Run fixture Node scripts as actual subprocesses on every host, without shell or PATHEXT dependence. */
export function installNodeProviderFixtureRouting(binDir: string): () => void {
    const originalSpawn = childProcess.spawn;
    const originalSpawnSync = childProcess.spawnSync;
    const root = resolve(binDir), originalPath = process.env.PATH, originalEndings = process.env.PATHEXT;
    process.env.PATH = [root, ...systemFolders].join(delimiter);
    if (process.platform === "win32") process.env.PATHEXT = ".;" + (originalEndings ?? "");
    const fixtureOf = (command: string) => process.platform === "win32" && command === "/bin/ps" ? join(root, "ps") : command;
    function isNodeFixture(command: string): boolean {
        if (dirname(resolve(command)) !== root || !existsSync(command)) return false;
        return /^#!.*(?:node|node\.exe)(?:\r?\n|$)/.test(readFileSync(command, "utf8").split("\n", 1)[0]);
    }
    childProcess.spawnSync = ((program: string, argsOrOptions: string[] | SpawnSyncOptions = [], suppliedOptions: SpawnSyncOptions = {}) => {
        const command = fixtureOf(program);
        const args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
        const options = Array.isArray(argsOrOptions) ? suppliedOptions : argsOrOptions;
        return isNodeFixture(command) ? originalSpawnSync(process.execPath, [command, ...args], options)
            : originalSpawnSync(command, args, options);
    }) as typeof childProcess.spawnSync;
    childProcess.spawn = ((command: string, argsOrOptions: string[] | SpawnOptions = [], suppliedOptions: SpawnOptions = {}) => {
        const args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
        const options = Array.isArray(argsOrOptions) ? suppliedOptions : argsOrOptions;
        return isNodeFixture(command) ? originalSpawn(process.execPath, [command, ...args], options)
            : originalSpawn(command, args, options);
    }) as typeof childProcess.spawn;
    syncBuiltinESMExports();
    return () => {
        childProcess.spawn = originalSpawn;
        childProcess.spawnSync = originalSpawnSync;
        syncBuiltinESMExports();
        if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
        if (originalEndings === undefined) delete process.env.PATHEXT; else process.env.PATHEXT = originalEndings;
    };
}

/** Equivalent routing inside a stdio MCP child, before its native ESM imports load. */
export function nodeProviderFixturePreloadSource(binDir: string): string {
    return `const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const root = ${JSON.stringify(resolve(binDir))};
process.env.PATH = [root, ...${JSON.stringify(systemFolders)}].join(path.delimiter);
if (process.platform === 'win32') process.env.PATHEXT = '.;' + (process.env.PATHEXT || '');
const originalSpawn = cp.spawn, originalSpawnSync = cp.spawnSync, onWindows = process.platform === 'win32';
function isFixture(command) {
    if (!path.isAbsolute(command) || !fs.existsSync(command) || ![path.dirname(command), path.dirname(fs.realpathSync(command))].includes(root)) return false;
    return /^#!.*(?:node|node\\.exe)(?:\\r?\\n|$)/.test(fs.readFileSync(command, 'utf8').split('\\n', 1)[0]);
}
cp.spawnSync = function(program, argsOrOptions = [], suppliedOptions = {}) {
    const command = onWindows && program === '/bin/ps' ? path.join(root, 'ps') : program;
    const args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
    const options = Array.isArray(argsOrOptions) ? suppliedOptions : argsOrOptions;
    return isFixture(command) ? originalSpawnSync(process.execPath, [command, ...args], options) : originalSpawnSync(command, args, options);
};
cp.spawn = function(command, argsOrOptions = [], suppliedOptions = {}) {
    const args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
    const options = Array.isArray(argsOrOptions) ? suppliedOptions : argsOrOptions;
    return isFixture(command) ? originalSpawn(process.execPath, [command, ...args], options) : originalSpawn(command, args, options);
};
require('node:module').syncBuiltinESMExports();\n`;
}
