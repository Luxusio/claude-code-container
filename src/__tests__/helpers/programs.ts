import { execFileSync, spawnSync } from "node:child_process";
import { hostProgram } from "@ccc/device-lab/program-search.js";

/** The name without spaces that Windows keeps for older programs, where it has one. */
const short = (file: string) => spawnSync(`for %I in ("${file}") do @echo %~sI`,{shell:true,encoding:"utf8",windowsHide:true}).stdout.trim() || file;
/** The real program of this computer. Ask before a test puts a stand-in of that name into PATH. */
export const realProgram = (name: string) => process.platform === "win32" ? short(hostProgram(name)) : execFileSync("/usr/bin/which",[name],{encoding:"utf8"}).trim();
/** The end of a PATH that has only the programs of the system besides the stand-ins. */
export const systemFolders = process.platform === "win32" ? ";" + (process.env.SystemRoot ?? "C:\\Windows") + "\\System32" : ":/usr/bin:/bin";
