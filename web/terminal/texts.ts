import { kindOf, type Kind } from "../../src/failure/domain/index.js";
import { RequestError } from "../app/contract";
import { explain, register } from "../app/errors";
import type { NoticeContent } from "../ui";
import type { InputProblem } from "./input";

register("sessionRead",{offline:({ended}) => ended
    ? "출력을 읽지 못했습니다. 다시 연결되면 자동으로 확인하니 기다리세요."
    : "프로그램은 아직 실행 중일 수 있습니다. 다시 연결되면 자동으로 확인하니 기다리세요."});
register("sessionInput",{
    undelivered:"마지막 입력이 전달되지 않았습니다. 화면을 확인한 뒤 다시 입력하세요.",
    unconfirmed:"마지막 입력이 전달되었는지 확인하는 중입니다. 자동으로 다시 보내지 않으니 화면을 확인한 뒤 입력하세요.",
    uncertain:"마지막 입력이 전달되었는지 알 수 없습니다. 화면을 확인하세요. 자동으로 다시 보내지 않습니다.",
    offline:"연결이 끊겨 입력을 보내지 않았습니다. 다시 연결된 뒤 입력하세요.",
    "too-large":"입력이 너무 큽니다. 나눠서 붙여넣으세요.",
});
const failure = (code: string, kind: Kind, action: string, details?: unknown) => new RequestError(code,"",details,{kind,action});
/** Whether a request found no server. */
export const isAway = (error: unknown) => error instanceof RequestError && ["offline","unconfirmed"].includes(error.code);
/** Why the output cannot be read. A lost answer means only that the server is away: reading changes nothing.
 *  Where the connection itself finds the server away, it does not know which request that was for. */
export const readProblem = (error: unknown, ended = false) =>
    explain(isAway(error) ? failure("offline","outside","sessionRead",ended ? {ended:true} : undefined) : error);
/** Input that did not arrive for sure. Why the server refused it says less than what happened to the input, and that says it all. */
export function inputProblem(kind: InputProblem, error?: unknown): NoticeContent | undefined {
    if (kind === "image") return explain(error);
    const code = kind === "unknown" ? "unconfirmed" : kind === "undecided" ? "uncertain" : kind;
    const shown = explain(failure(code,kindOf(code) ?? "state","sessionInput"));
    return shown && {kind:shown.kind,text:shown.text};
}
