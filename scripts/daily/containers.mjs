// Containers of one user of the everyday tasks. Every task has a home of its own, so nothing else can be meant.
import { spawnSync } from "node:child_process";

export const engine = process.env.DAILY_ENGINE ?? "docker";
export const run = (...args) => { const r = spawnSync(engine,args,{encoding:"utf8"}); if (r.status !== 0) throw new Error(engine + " " + args.join(" ") + ":\n" + r.stderr); return r.stdout.trim(); };
export function containers(home) {
    const ids = run("ps","-aq","--no-trunc").split("\n").filter(Boolean);
    if (!ids.length) return [];
    // Another task can remove its containers meanwhile. The others are named all the same.
    const r = spawnSync(engine,["inspect",...ids],{encoding:"utf8"});
    if (r.status !== 0 && !/^(?:.*no such (?:object|container).*\s*)+$/i.test(r.stderr)) throw new Error(engine + " inspect:\n" + r.stderr);
    return JSON.parse(r.stdout).filter(c => c.Mounts.some(m => (m.Source ?? "").startsWith(home + "/"))).map(c => ({id:c.Id,name:c.Name.replace(/^\//,""),state:c.State.Status,labels:c.Config.Labels}));
}
/** The page keeps a container that it prepared until somebody stops it, also when the message then went to this computer. */
export function leaveNone(home) { if (spawnSync(engine,["info"],{stdio:"ignore"}).status === 0) cleanUp(home); }
export function cleanUp(home) { for (const {id} of containers(home)) run("rm","-f",id); }
/** What an update brings: another image under the same name. */
export function newImage() {
    const r = spawnSync(engine,["build","-t","ccc","-"],{input:"FROM ccc\nLABEL daily.update=" + Date.now() + "\n",encoding:"utf8"});
    if (r.status !== 0) throw new Error(r.stderr);
}
