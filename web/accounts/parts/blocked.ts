import { blockedText, type Blocked, type BlockedReason } from "../../../src/account/domain/index.js";
import { timeText } from "../../ui/atoms/time";

/** `signIn`: a new sign-in can end it. `usable`: the user may start all the same, because only the CLI knows its limit exactly. */
const ways: Record<BlockedReason,{badge: string; signIn?: true; usable?: true}> = {
    login:{badge:"로그인 필요",signIn:true},
    changed:{badge:"다른 계정으로 바뀜",signIn:true},
    limit:{badge:"한도 도달",usable:true},
};
/** Where the user looks after accounts. */
export const accountsNext = {label:"계정 열기",panel:"accounts"};

/** The only place of the page that says why an account cannot be used: in one or two words, in a sentence, and what to do next.
 *  `whose` ends with "계정" and says how the user knows it at that place. */
export function accountProblem(blocked: Blocked, whose = "이 계정") {
    const {reason,retryAt} = blocked, {badge,signIn = false,usable = false} = ways[reason];
    const until = reason === "limit" && retryAt !== undefined ? " 초기화: " + timeText(retryAt) + "." : "";
    return {badge,signIn,usable,text:blockedText(blocked,whose) + until};
}
