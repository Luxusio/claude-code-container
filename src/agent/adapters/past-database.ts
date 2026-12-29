import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { openFile, UnsafeFile } from "@ccc/safe-files";

export type Row = Record<string,unknown>;
/** What to read of one table. A table without the `columns` has no rows, or is an error if it `must` be there. */
export interface Wanted {
    table: string;
    must?: true;
    /** The names in the rows, and those in the table. */
    columns: Record<string,string>;
    optional?: Record<string,string>;
    where: Record<string,string>;
    whereIfThere?: Record<string,string>;
    /** Parts of columns that hold JSON: the name in the rows, the column and the path in it. */
    json?: Record<string,readonly [string,string]>;
    /** Only so many rows, those with the highest value in this column. */
    newest?: {by: string; most: number};
}
const longestMs = 15_000, longestAnswer = 32 * 1024 * 1024;

/** Reads as SQL what the file says it has. Only real tables count: a view could count for ever. */
const reader = `const {DatabaseSync} = require("node:sqlite"), {Worker} = require("node:worker_threads");
// This process ends by itself as well, also while it waits inside of SQLite and when the one that asked is gone.
const watch = new Worker("setTimeout(() => process.kill(process.pid,'SIGKILL')," + Number(process.argv[1]) + ")",{eval:true}), watched = new Promise(done => watch.once("online",done));
let given = "";
process.stdin.setEncoding("utf8").on("data",part => { given += part; }).on("end",async () => {
    await watched;
    watch.unref();
    const {path,wanted} = JSON.parse(given), db = new DatabaseSync(path,{readOnly:true,timeout:2000}), name = n => '"' + n.replaceAll('"','""') + '"', rows = [];
    for (const {table,must,columns,optional = {},where,whereIfThere = {},json = {},newest} of wanted) {
        const isTable = db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table);
        const has = new Set(isTable ? db.prepare("select name from pragma_table_info(?)").all(table).map(c => c.name) : []);
        const lacks = [...Object.values(columns),...Object.keys(where),...Object.values(json).map(([c]) => c)].filter(c => !has.has(c));
        if (lacks.length) { if (must) throw new Error("No table " + table + " with " + lacks.join(", ")); continue; }
        const shown = [...Object.entries(columns).map(([as,c]) => name(c) + " as " + name(as)),...Object.entries(optional).map(([as,c]) => (has.has(c) ? name(c) : "null") + " as " + name(as)),
            ...Object.entries(json).map(([as,[c,path]]) => "case when json_valid(" + name(c) + ") then substr(json_extract(" + name(c) + ",'" + path.replaceAll("'","''") + "'),1,40000) end as " + name(as))];
        const tests = [...Object.entries(where),...Object.entries(whereIfThere).filter(([c]) => has.has(c))].map(([c,test]) => name(c) + " " + test);
        for (const row of db.prepare("select " + shown.join(", ") + " from " + name(table) + (tests.length ? " where " + tests.join(" and ") : "") + (newest ? " order by " + name(newest.by) + " desc limit " + Number(newest.most) : "")).iterate()) rows.push({...row,table});
    }
    process.stdout.write(JSON.stringify(rows,(_,value) => typeof value === "bigint" ? String(value) : value));
});`;

/**
 * Rows of a database that another tool keeps and a container may have written. Whoever made the file decides how long a question to it
 * takes, and a thread that waits for SQLite cannot be ended. So another process asks, and it is ended after a while.
 * Only read, also while the tool has it open. A file that is not there has no rows. `root`: the file has to lie below it.
 */
export async function rowsOf(path: string, wanted: readonly Wanted[], root?: string, limit = longestMs): Promise<Row[]> {
    try { await (await openFile(path,root)).close(); }
    catch (error) { if (["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return []; throw error; }
    // The update of Node.js may have removed the running one.
    if (!existsSync(process.execPath)) throw new Error("Node.js was updated. Restart the CCC server to read " + path);
    return new Promise((done,failed) => {
        const child = spawn(process.execPath,["--no-warnings","-e",reader,String(limit + 1000)],{cwd:dirname(process.execPath),stdio:["pipe","pipe","pipe"],windowsHide:true,
            // Ctrl+C in the terminal of the server is not meant for it. It ends by itself after its time.
            detached:process.platform !== "win32",
            env:process.platform === "win32" ? {SystemRoot:process.env.SystemRoot} : {}});
        const parts: Buffer[] = [];
        let size = 0, problem = "", why: Error | undefined;
        const stop = (error: Error) => { why ??= error; child.kill("SIGKILL"); };
        const timer = setTimeout(() => { stop(new Error("This database did not answer in time: " + path)); },limit);
        child.stdout.on("data",(part: Buffer) => { if ((size += part.length) > longestAnswer) stop(new UnsafeFile("large",path)); else parts.push(part); });
        child.stderr.on("data",(part: Buffer) => { if (problem.length < 2000) problem += String(part); });
        child.stdin.on("error",() => { /* its exit says why */ });
        child.once("error",error => { clearTimeout(timer); failed(error); });
        child.once("close",code => {
            clearTimeout(timer);
            if (why || code !== 0) { failed(why ?? new Error("This database cannot be read: " + path + ": " + (/^\w*Error: .*$/m.exec(problem)?.[0] ?? code))); return; }
            try { done(JSON.parse(Buffer.concat(parts).toString("utf8")) as Row[]); } catch (error) { failed(error as Error); }
        });
        child.stdin.end(JSON.stringify({path,wanted}));
    });
}
