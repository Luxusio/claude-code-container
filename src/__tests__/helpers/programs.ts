import { execFileSync } from "node:child_process";
import { hostProgram } from "@ccc/device-lab/program-search.js";

/** The real program of this computer. Ask before a test puts a stand-in of that name into PATH. */
export const realProgram = (name: string) => process.platform === "win32" ? hostProgram(name) : execFileSync("/usr/bin/which",[name],{encoding:"utf8"}).trim();
