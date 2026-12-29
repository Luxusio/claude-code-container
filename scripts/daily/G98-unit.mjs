import { spawnSync } from "node:child_process";
if (process.argv[2]) { const r = spawnSync("git",["apply","-R","--ignore-whitespace","scripts/daily/repair.patch"],{encoding:"utf8"}); console.log("without the repair",r.status,r.stderr); }
const r = spawnSync("npx",["vitest","run","src/__tests__/git-windows.test.ts"],{encoding:"utf8",shell:true});
console.log((r.stdout + r.stderr).slice(-9000)); process.exit(r.status);
