import type { Options } from "../app/store";
import type { NoticeContent } from "../ui";

/** A terminal breaks a long path anywhere, and Windows can write one in two ways and in any letter case. */
const plain = (path: string, windows: boolean) => {
    const text = path.replace(/\s+/g,"");
    return windows ? text.replace(/^\\\\\?\\/,"").replaceAll("/","\\").toLowerCase() : text;
};
/** Codex keeps the whole path of each conversation in a list of its own (`state_*`), and looks nowhere else. After its folder came to another place it
 *  finds none of them until that list is out of the way: then it makes a new one from the files. Seen with Codex 0.180.
 *  A conversation that was deleted ends with the same words, but with a path in the folder of now. */
export function movedCodex(screen: string, session: string, {codexFolder,platform}: Pick<Options,"codexFolder" | "platform">): Pick<NoticeContent,"text" | "output"> | undefined {
    const windows = platform === "win32", path = /Failedto(?:resume|fork)sessionfrom(.+?\.jsonl):/.exec(screen.replace(/\s+/g,""))?.[1];
    if (!path || !codexFolder || plain(path,windows).startsWith(plain(codexFolder,windows) + (windows ? "\\" : "/"))) return undefined;
    // A folder of its own each time, so that no earlier list is written over.
    const at = (name: string) => windows ? '"' + codexFolder + "\\" + name + '"' : "'" + (codexFolder + "/" + name).replaceAll("'","'\\''") + "'";
    const aside = at("old-" + session.slice(0,8)), list = windows ? at("state_*") : at("state_") + "*";
    return {text:"Codex가 이 대화를 예전 폴더 위치에서 찾다가 끝났습니다. Codex의 대화 목록에는 폴더를 옮기기 전의 위치가 적혀 있습니다. Codex를 업데이트하거나 다시 설치해도 그대로입니다.\n"
        + "1. 열려 있는 Codex를 모두 끝내세요.\n2. 터미널에서 아래 명령을 실행하세요. 목록만 옆 폴더로 옮기고 아무것도 지우지 않습니다.\n"
        + "3. ‘대화 이어가기’를 누르세요. Codex가 대화 파일을 읽어 목록을 새로 만듭니다.",
        // The server of Codex goes on in the background and would keep the old list open. Both shells of Windows know these words.
        output:"codex app-server daemon stop\n" + (windows ? "mkdir " + aside + "\nmove " + list + " " + aside : "mkdir " + aside + " && mv " + list + " " + aside)};
}
