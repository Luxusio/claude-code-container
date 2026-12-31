import { confirm, h, marked } from "../ui";
import type { Sent, StepDefinition } from "./model";

/** Both questions name their rule, and `signal` takes them away when the user leaves it. */
export const reviewing = (rule: string, {id,grants,code = ""}: StepDefinition, signal: AbortSignal) =>
    confirm({title:"‘" + rule + "’ 코드 검토: " + id,action:"검토함",signal,
        text:"허용한 작업: " + (grants?.join(", ") || "없음"),effects:h("pre",{class:"auto-review",tabIndex:0},...marked(code))});
export const sending = (rule: string, sent: Sent[], signal: AbortSignal) =>
    confirm({title:"‘" + rule + "’에서 비밀 값과 함께 보내는 값",action:"확인함",signal,
        text:"이 자동화는 플러그인에 저장한 비밀 값을 아래 값과 함께 사용합니다. 나중에 저장하는 비밀 값도 같습니다. 모르는 서비스나 서버를 가리키는 값이면 취소하세요.\n\n"
            + sent.map(s => s.title + ": " + s.value + (s.usual ? " (플러그인 설정: " + s.usual + ")" : "")).join("\n")});
