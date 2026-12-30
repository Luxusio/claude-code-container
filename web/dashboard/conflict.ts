import type { Change, DashboardDocument, LayoutDocument } from "../../src/dashboard/domain/index.js";
import { button, dialog, h } from "../ui";
import { changeList } from "./review";

type Doc = DashboardDocument | LayoutDocument;
/** What the server says when somebody else saved first: what is there now, and what saving mine would change in it. */
interface Theirs { revision?: number; doc?: Doc; changes?: Change[] }
export const theirsOf = (error: unknown) => {
    const {code,details} = error as {code?: string; details?: Theirs};
    return code === "changed" ? details : undefined;
};
/** Whose is kept. Nothing: the user goes on with what they were doing. `plain`: for who arranges 홈 by hand and never sees the code that the list of changes speaks of. */
export const askWhose = ({doc,changes = []}: Theirs, plain = false, signal?: AbortSignal) => dialog<"theirs" | "mine">(doc ? "다른 화면에서 먼저 저장했습니다" : "다른 화면에서 삭제했습니다",close => [
    h("p",{},!doc ? "내 내용으로 새로 저장할 수 있습니다." : plain ? "내 내용으로 저장하면 다른 화면에서 바꾼 배치는 없어집니다." : "저장된 내용에서 내 내용으로 바뀌는 부분입니다."),!plain && changeList(changes),
    h("div",{class:"ui-actions end"},button("계속 편집",() => close()),button(doc ? "내 변경을 버리고 저장된 내용 열기" : "내 변경 버리기",() => close("theirs")),
        button("내 내용으로 저장",() => close("mine"),{kind:"main"}))],{wide:true,signal});
