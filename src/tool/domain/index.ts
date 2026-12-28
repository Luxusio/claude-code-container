import { talkRuntimes, type TalkRuntime } from "../../agent/domain/conversation.js";

/** The AI tools that CCC starts on this computer, each by one command. */
export const tools = talkRuntimes;
export type Tool = TalkRuntime;
const commands: Partial<Record<Tool,string>> = {antigravity:"agy"};
export const commandOf = (tool: Tool) => commands[tool] ?? tool;
export const isTool = (name: string): name is Tool => (tools as readonly string[]).includes(name);

/** Where a program was found. They are asked in this order, and the first one that runs is used.
 *  `chosen`: the file that the user named. Then nobody else is asked, because another program in its place would be a surprise.
 *  `path`: PATH as the system has it now. `manager`: a version manager that was asked itself, for the folder of the session.
 *  `official`: the folder that the installer of the maker uses. */
export type Source = "chosen" | "path" | "manager" | "official";
/** What starts a program. `args` come before those of the caller. */
export interface Program { file: string; args: string[] }
export interface Found extends Program { /** The file as the user knows it. */ path: string; source: Source; /** Missing if the program runs, but does not say it. */ version?: string }
/** A place in which nothing usable was. `broken`: a program is there, but does not run. */
export interface Looked { source: Source; where: string; problem: "absent" | "broken"; why?: string }
export interface Search { tool: Tool; found?: Found; looked: Looked[] }

export const versionIn = (text: string) => /\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/.exec(text)?.[0];
