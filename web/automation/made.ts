import { notice } from "../ui";
import type { RuleDetail } from "./model";

/** What an agent did last with a rule, and the way back. Nothing once the user has changed it themselves. A new rule has no way back but its end. */
export function madeByAgent({by,enabled,active}: RuleDetail, {off,undo,remove}: {off(): unknown; undo(): unknown; remove(): unknown}) {
    if (!by) return undefined;
    const did = !by.before ? "AI가 만들었습니다" : "AI가 바꿨습니다";
    return notice({kind:"info",text:`“${by.words}”라는 말로 ${did}.` + (enabled ? "" : active === undefined ? " 아직 꺼져 있습니다." : " 지금은 꺼져 있습니다.")},
        {next:[...(enabled ? [{label:"끄기",run:off}] : []),by.before ? {label:"되돌리기",run:undo} : {label:"삭제",run:remove}]});
}
