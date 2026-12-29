import type { NoticeContent } from "../ui";

/** What Codex can ask in English before the conversation begins. The user answers it in the terminal; CCC only explains it and never decides. */
const questions = [
    {name:"trust",has:["Trust this folder?","Trust and continue"],title:"Codex가 이 폴더를 믿어도 되는지 묻습니다",
        text:"믿으면 Codex가 이 폴더의 파일을 읽고 고치고 실행합니다. 폴더에 들어 있는 설정이 저절로 실행될 수도 있습니다.\n아는 폴더면 Enter를 누르세요. 다음부터는 묻지 않습니다.\n모르는 폴더면 Ctrl+C를 눌러 끝내세요."},
    {name:"sandbox",has:["Set up default sandbox","Use non-admin sandbox"],title:"Codex가 이 컴퓨터를 어떻게 보호할지 묻습니다",
        text:"보호 장치가 있으면 Codex는 이 폴더의 파일만 바로 고치고, 그 밖의 일은 먼저 묻습니다. 한 번만 고르면 됩니다.\n이 컴퓨터의 관리자면 1을 누르고 Enter를 누르세요. Windows가 허락을 물을 수 있습니다.\n관리자가 아니면 2를 누르고 Enter를 누르세요. 보호가 조금 약합니다.",isLow:true},
    {name:"hooks",has:["Hooks need review","Continue without trusting"],title:"Codex가 훅을 실행해도 되는지 묻습니다",
        text:"훅은 Codex가 일하는 동안 저절로 실행되는 명령입니다. 믿으면 Codex의 보호 장치 밖에서 실행됩니다.\n잘 모르겠으면 3을 누르세요. 훅 없이 시작합니다.\n직접 넣은 훅이면 2, 먼저 내용을 보려면 1을 누르세요."},
] as const;
export type Opening = {name: "trust" | "sandbox" | "hooks"} & Pick<NoticeContent,"text"> & {title: string; /** It stands at the lower end of the screen, where Codex is typed into. */ isLow?: true};

/** A narrow terminal breaks the lines elsewhere. */
const plain = (screen: string) => screen.replace(/\s+/g," ");
/** Nothing for wording that is not known: the question itself is still on the screen. */
export function openingQuestion(runtime: string, screen: string): Opening | undefined {
    const text = plain(screen);
    return runtime === "codex" ? questions.find(q => q.has.every(part => text.includes(part))) : undefined;
}
/** The list that Codex opens when the user wants to see the hooks first. */
export const listsHooks = (screen: string) => plain(screen).includes("Lifecycle hooks from config");
/** Whether this key answers the question about the hooks with a look at them first. Undefined: it does not answer it. */
export function wantsHooks(key: string, screen: string): boolean | undefined {
    if (key === "Enter") return /› ?1\. Review hooks/.test(plain(screen));
    return key === "1" ? true : ["2","3","Escape"].includes(key) ? false : undefined;
}
