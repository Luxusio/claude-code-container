/** One value that an agent reports besides its answer. */
export interface Field { name: string; title: string; type: "text" | "number" | "boolean" | "choice"; choices?: string[] }
export type FieldValue = string | number | boolean;
/** What an agent says about a yes or no that it could not find out. Nothing may take it for a no. */
export const notKnown = "unknown";
export interface Report { answer: string; fields: Record<string,FieldValue> }

/** One skill that the first message calls by its name in the CLI. Without `plugin` it is one of the user's own. */
export interface SkillCall { plugin?: string; command: string }

/** Work of CCC itself in an ordinary terminal session. The agent says with `finish_task` that it is done. Nothing is read from its output.
 *  Neither the task nor the report is kept here. */
export interface Assignment {
    fields: Field[];
    /** When its terminal was opened. */
    at: number;
    /** It stopped without a report and was asked for one. That happens once. */
    asked?: boolean;
    /** When it last stopped and nobody has heard of it since. */
    quiet?: number;
    /** CCC's own open question to the user about it. */
    question?: string;
    /** The last question of the agent itself. The question is in the inbox, which outlives the server. */
    asking?: string;
    /** Reports with values that did not fit, one after the other. */
    wrong?: number;
    reported?: number;
    cancelled?: boolean;
}

export const maximumFields = 20;
export const maximumAnswer = 32768;
/** The tool, as both CLIs name the server that has it. */
export const reportServer = "ccc_agent", reportTool = "finish_task", askTool = "ask_user", inputTool = "task_input";
/** Room for `assigned` behind the longest prompt. */
export const longestAssigned = 400;
const instruction = (from: string) => "\n\n(This task comes from " + from + " in CCC. When it is done, call the tool " + reportTool
    + " once with your result. Only that ends the task. If you need a decision of the user, call " + askTool + " and end your turn.)";
/** A command of the CLI takes the text behind it as its arguments, so nothing is added there. The agent is then asked when it stops. */
export const assigned = (task: string, said = false) => task.trimStart().startsWith("/") ? task : task + instruction(said ? "the user" : "an automation of the user");
/** Words, numbers and names, on one line and with nothing that a shell or Claude reads as more than text. No word is an option, another command or the path of a file to attach. */
const plainInput = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}_.,:/#@+?!-]| (?![-/@#!]))*$/u;
/** The first message that calls a skill. Claude puts what follows the command into the text of the skill and into shell commands that the skill runs by itself,
 *  so an input that is more than plain words waits for the agent as `kept`, to be read with a tool. Codex passes on the message as it is. */
export function called(provider: string, {plugin,command}: SkillCall, input: string): {message: string; kept?: string} {
    const name = (plugin ? plugin + ":" : "") + command, text = input.trim();
    if (!text) return {message:provider === "claude" ? "/" + name : assigned("$" + name)};
    if (provider !== "claude") return {message:assigned("$" + name + " " + text)};
    return plainInput.test(text) ? {message:"/" + name + " " + text}
        : {message:"/" + name + " Read the input of this task with the tool " + inputTool + " of " + reportServer + " first.",kept:text};
}
/** What the agent hears when it stops too early. */
export const reminder = "CCC has no result of this task yet. If it is done or cannot be done, call the tool " + reportTool
    + " now. If you need something from the user, call " + askTool + ". If you wait for work in the background, stop again.";

export interface Asked { question: string; choices: string[]; recommended?: number; why?: string }
/** The question as the user reads it, with the recommended choice first. A choice is named by its own words, so its answer needs no list to be understood. */
export function questionOf({question,choices,recommended,why}: Asked) {
    const advice = recommended === undefined ? undefined : choices[recommended];
    return {text:[question.trim(),advice !== undefined ? "추천: " + advice + (why?.trim() ? "\n" + why.trim() : "") : why?.trim()].filter(Boolean).join("\n\n"),
        choices:[...new Set(advice === undefined ? choices : [advice,...choices])].map(label => ({id:label,label}))};
}

/** An agent that gets the same report wrong this often needs help. */
export const mostWrong = 5;
/** Longer than any CLI needs to take its first message. */
export const startsWithin = 60_000;
/** After a restart the server gets the open questions back from the inbox a moment later than the first agent asks for its answer. */
export const restoredWithin = 60_000;
/** Work in the background of an agent that has stopped may take a while. */
export const quietFor = 10 * 60_000;
export const questions = {
    start:"맡긴 일을 아직 시작하지 않았습니다. 세션을 열어 폴더 확인이나 로그인 화면이 떠 있는지 보세요.",
    silent:"결과를 알리지 않고 멈췄습니다. 세션을 열어 확인하고 이어서 지시하세요.",
    failed:"AI 도구가 오류로 멈췄습니다. 세션을 열어 확인하세요. 사용 한도나 연결 때문일 수 있습니다.",
    wrong:"결과를 여러 번 잘못된 형식으로 알렸습니다. 세션을 열어 확인하고 이어서 지시하세요.",
};
/** The question that is due although no event came. */
export function overdue({at,quiet,question,reported,cancelled}: Assignment, begun: boolean, now: number): keyof typeof questions | undefined {
    if (reported !== undefined || cancelled || question) return undefined;
    if (!begun) return now - at >= startsWithin ? "start" : undefined;
    return quiet !== undefined && now - quiet >= quietFor ? "silent" : undefined;
}
