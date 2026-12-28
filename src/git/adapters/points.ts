import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Point, PointState } from "../domain/model.js";
import { openRepository, snapshot } from "./repository.js";
import { maybe, read } from "./run.js";

const submodule = z.object({path:z.string(),recorded:z.string(),actual:z.string().optional(),state:z.enum(["same","different","missing","unreadable","skipped"])});
const state = z.object({checkout:z.string(),name:z.string(),head:z.string().optional(),branch:z.string().optional(),changes:z.number().optional(),more:z.boolean().optional(),
    operation:z.enum(["merge","rebase","cherry-pick","revert","am"]).optional(),problem:z.string().optional(),submodules:z.array(submodule)});
export const pointStore = jsonStore<Point[]>({file:"git/points.json",version:1,initial:() => [],
    schema:z.array(z.object({id:z.string(),project:z.string(),session:z.string(),at:z.number(),note:z.string(),states:z.array(state)}))});

const looked = 50;
/** HEAD, branch and submodule commits of one checkout. Changes files and index of nothing. */
export async function pointState(checkout: string, name: string, cwd: string): Promise<PointState> {
    try {
        const repo = await openRepository(cwd), now = await snapshot(repo);
        const {out,truncated} = await read(repo,["ls-tree","-r","-z","--format=%(objectmode) %(objectname) %(path)",now.head || "HEAD"],{codes:[0,128],limit:64 * 1024 * 1024});
        const links = out.toString("utf8").split("\0").filter(l => l.startsWith("160000 ")).map(l => ({recorded:l.slice(7).split(" ")[0],path:l.slice(7).split(" ").slice(1).join(" ")}));
        const submodules = await Promise.all(links.slice(0,500).map(async ({path,recorded},i): Promise<PointState["submodules"][number]> => {
            if (i >= looked) return {path,recorded,state:"skipped"};
            const folder = join(repo.cwd,path);
            if (!existsSync(join(folder,".git"))) return {path,recorded,state:"missing"};
            const actual = await maybe({cwd:folder},["rev-parse","--verify","--quiet","HEAD"]).catch(() => undefined);
            return actual ? {path,recorded,actual,state:actual === recorded ? "same" : "different"} : {path,recorded,state:"unreadable"};
        }));
        return {checkout,name,head:now.head,branch:now.branch,changes:new Set(now.changes.map(c => c.path)).size,...(now.truncated || now.unlisted || truncated ? {more:true} : {}),
            ...(now.operation ? {operation:now.operation.kind} : {}),submodules};
    } catch (error) { return {checkout,name,problem:(error as {code?: string}).code ?? "not-readable",submodules:[]}; }
}
