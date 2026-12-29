import { wakingWords } from "../../agent/domain/message.js";
import { cut, longest, record, word, unknown, type Told } from "./entry.js";

/** One line of `transcript.jsonl` of Antigravity. Its documentation names the file but not its content, which was read from real files on 2026-12-27.
 *  Only what the user and the model said is taken. */
export function antigravityLine(value: unknown): Told[] {
    const line = record(value), at = Date.parse(word(line.created_at)), text = word(line.content), id = "step:" + String(line.step_index);
    if (line.source === "USER_EXPLICIT" && line.type === "USER_INPUT") {
        if (!Number.isFinite(at)) return [unknown];
        // The app adds the time and open files in tags of their own.
        const open = "<USER_REQUEST>", from = text.indexOf(open), to = from < 0 ? -1 : text.indexOf("</USER_REQUEST>",from), said = (to < 0 ? text : text.slice(from + open.length,to)).trim();
        // CCC can only type, so what came with this prompt stands in it. It is no word of the user.
        return said ? [{id,at,kind:"user",text:said.startsWith(wakingWords) ? wakingWords : cut(said,longest.text)}] : [];
    }
    return line.source === "MODEL" && line.type === "PLANNER_RESPONSE" && text.trim() && Number.isFinite(at) ? [{id,at,kind:"answer",text:cut(text.trim(),longest.text)}] : [];
}
