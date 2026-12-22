import { blockedText, type Blocked, type BlockedReason } from "../../../src/account/domain/index.js";
import { timeText } from "../../ui/atoms/time";

/** `signIn`: a new sign-in can end it. For the others it would only end a login that is still good.
 *  `usable`: the user may still choose the account. The fact is a note of an earlier attempt or lookup, and only a start finds out anew.
 *  `loginWorks`: only the use is held up, not the login. */
const ways: Record<BlockedReason,{badge: string; signIn?: true; usable?: true; loginWorks?: true}> = {
    login:{badge:"로그인 필요",signIn:true},
    changed:{badge:"다른 계정으로 바뀜",signIn:true},
    unread:{badge:"로그인을 읽지 못함"},
    missing:{badge:"프로필 폴더 없음"},
    renewal:{badge:"로그인 갱신 실패",signIn:true,usable:true},
    limit:{badge:"한도 도달",usable:true,loginWorks:true},
};
/** Where the user looks after accounts. */
export const accountsNext = {label:"프로필과 계정 열기",panel:"accounts"};

/** The only place of the page that says why an account cannot be used: in one or two words, in a sentence, and what to do next.
 *  `whose` ends with "계정" and says how the user knows it at that place. */
export function accountProblem(blocked: Blocked, whose = "이 계정") {
    const {reason,retryAt} = blocked, {badge,signIn = false,usable = false,loginWorks = false} = ways[reason];
    const until = reason === "limit" && retryAt !== undefined ? " 초기화: " + timeText(retryAt) + "." : "";
    return {badge,signIn,usable,loginWorks,text:blockedText(blocked,whose) + until};
}
