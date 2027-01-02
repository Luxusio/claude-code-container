import type { NoticeContent } from "../ui";

/** One answer that the user can choose. `says`: its first words on the screen, `then`: what it leads to. */
interface Choice { says: RegExp; then: string; /** Not every user or version is offered it. */ rare?: true }
interface Question { name: string; runtime: "claude" | "codex"; title: string; text: string;
    /** All of it is on the screen. */ has: readonly (string | RegExp)[];
    /** A list with the mark of Claude in it, and those of its lines that need words. Missing: the question has no such list. */ choices?: readonly Choice[];
    /** It stands at the lower end of the screen, where Codex is typed into. */ isLow?: true }
const trusted = "이 폴더의 파일을 읽고 고치고 실행합니다. 폴더에 들어 있는 설정이 저절로 실행될 수도 있습니다.";
/** What a tool can ask in English in its terminal before it takes words. The user answers it there; CCC only explains it and never decides.
 *  Which key does what stands on the screen, because the order and the marked line change with the version. */
const questions: readonly Question[] = [
    {runtime:"codex",name:"trust",has:["Trust this folder?","Trust and continue"],title:"Codex가 이 폴더를 믿어도 되는지 묻습니다",
        text:"믿으면 Codex가 " + trusted + "\n아는 폴더면 Enter를 누르세요. 다음부터는 묻지 않습니다.\n모르는 폴더면 Ctrl+C를 눌러 끝내세요."},
    {runtime:"codex",name:"sandbox",has:["Set up default sandbox","Use non-admin sandbox"],title:"Codex가 이 컴퓨터를 어떻게 보호할지 묻습니다",
        text:"보호 장치가 있으면 Codex는 이 폴더의 파일만 바로 고치고, 그 밖의 일은 먼저 묻습니다. 한 번만 고르면 됩니다.\n이 컴퓨터의 관리자면 1을 누르고 Enter를 누르세요. Windows가 허락을 물을 수 있습니다.\n관리자가 아니면 2를 누르고 Enter를 누르세요. 보호가 조금 약합니다.",isLow:true},
    {runtime:"codex",name:"hooks",has:["Hooks need review","Continue without trusting"],title:"Codex가 훅을 실행해도 되는지 묻습니다",
        text:"훅은 Codex가 일하는 동안 저절로 실행되는 명령입니다. 믿으면 Codex의 보호 장치 밖에서 실행됩니다.\n잘 모르겠으면 3을 누르세요. 훅 없이 시작합니다.\n직접 넣은 훅이면 2, 먼저 내용을 보려면 1을 누르세요."},
    {runtime:"claude",name:"trust",has:[/Trust this folder\?|Do you trust the files/],title:"Claude가 이 폴더를 믿어도 되는지 묻습니다",
        text:"믿으면 Claude가 " + trusted + " 아는 폴더일 때만 믿으세요.",
        choices:[{says:/Yes, (?:I trust|proceed)/,then:"이 폴더를 믿고 시작합니다."},{says:/No, exit/,then:"Claude를 끝냅니다."}]},
    {runtime:"claude",name:"repository",has:[/Trust this repository\b.{0,30}\?/],title:"Claude가 이 저장소 전체를 믿어도 되는지 묻습니다",
        text:"이 폴더가 들어 있는 Git 저장소이고, 그 위치는 물음 아래에 나옵니다. 믿으면 Claude가 그 안의 모든 파일을 읽고 고치고 실행합니다. 물음에 home folder가 있으면 내 홈 폴더도 들어갑니다. 아는 곳일 때만 믿으세요.",
        choices:[{says:/Yes, I trust/,then:"저장소 전체를 믿고 시작합니다."},{says:/No, exit/,then:"Claude를 끝냅니다."}]},
    {runtime:"claude",name:"bypass",has:[/WARNING: .{0,40}Bypass Permissions mode/],title:"Claude가 허락을 묻지 않고 일해도 되는지 묻습니다",
        text:"받아들이면 Claude가 위험할 수 있는 명령도 묻지 않고 실행합니다. 이 컴퓨터에서 바로 실행 중이면 권하지 않습니다.",
        choices:[{says:/Yes, I accept/,then:"묻지 않는 방식으로 시작합니다."},{says:/No, exit/,then:"Claude를 끝냅니다."}]},
    {runtime:"claude",name:"auto",has:["Make auto mode your default"],title:"Claude가 앞으로 자동 모드로 시작할지 묻습니다",
        text:"자동 모드에서는 Claude가 일마다 위험한지 스스로 살펴, 괜찮아 보이면 묻지 않고 하고 나머지는 막습니다.",
        choices:[{says:/Yes, set auto mode/,then:"지금부터 자동 모드를 쓰고, 다음에도 그렇게 시작합니다."},{says:/No, keep/,then:"지금 방식을 그대로 씁니다."}]},
    {runtime:"claude",name:"theme",has:["Choose the text style"],title:"Claude가 터미널에서 쓸 색을 묻습니다",
        text:"보기에만 영향이 있습니다. ↑↓ 키로 고르고 Enter를 누르세요. 잘 모르겠으면 그대로 Enter를 누르세요.",choices:[]},
    {runtime:"claude",name:"key",has:["Do you want to use this API key"],title:"Claude가 이 컴퓨터에 설정된 API 키를 쓸지 묻습니다",
        text:"환경 변수 ANTHROPIC_API_KEY에 키가 있습니다. 이 키를 쓰면 요금이 키의 주인에게 청구됩니다.",
        choices:[{says:/Yes\b/,then:"이 키를 씁니다."},{says:/No\b/,then:"이 키를 쓰지 않습니다. 로그인하지 않았다면 다음에 로그인을 묻습니다."}]},
    {runtime:"claude",name:"notes",has:["Security notes","Press Enter to continue"],title:"Claude가 시작하기 전에 주의할 점을 알립니다",
        text:"Claude도 틀릴 수 있으니 한 일을 확인하고, 믿는 코드에만 쓰라는 내용입니다.\n읽었으면 Enter를 누르세요."},
    {runtime:"claude",name:"login",has:["Select login method"],title:"Claude가 어떻게 로그인할지 묻습니다",
        text:"고르면 브라우저에서 로그인하는 화면으로 이어집니다.",
        choices:[{says:/Claude account with subscription/,then:"Pro, Max, Team, Enterprise 구독으로 씁니다."},{says:/Anthropic Console account/,then:"쓴 만큼 내는 API 계정으로 씁니다."},
            {says:/3rd-party platform/,then:"회사가 마련한 Bedrock, Foundry, Vertex AI로 씁니다.",rare:true}]},
    {runtime:"claude",name:"code",has:["Paste code here if prompted"],title:"Claude가 브라우저에서 로그인하기를 기다립니다",
        text:"브라우저가 열리지 않았으면 터미널에 나온 https 주소를 복사해 브라우저에서 여세요.\n로그인한 뒤 브라우저에 코드가 나오면 터미널에 붙여 넣고 Enter를 누르세요."},
    {runtime:"claude",name:"mcp",has:["New MCP server found in this project"],title:"Claude가 이 프로젝트의 MCP 서버를 쓸지 묻습니다",
        text:"MCP 서버는 Claude에 도구를 더하는 프로그램이고, 이 컴퓨터에서 실행됩니다. 누가 넣었는지 모르면 쓰지 마세요.",
        choices:[{says:/Use this MCP server/,then:"이 서버만 씁니다."},{says:/Use this and all future/,then:"이 프로젝트에 앞으로 생기는 서버도 묻지 않고 씁니다."},{says:/Continue without/,then:"이 서버 없이 시작합니다."}]},
    {runtime:"claude",name:"imports",has:["Allow external CLAUDE.md file imports"],title:"Claude가 이 폴더 밖의 파일을 읽어도 되는지 묻습니다",
        text:"이 프로젝트의 CLAUDE.md가 폴더 밖의 파일을 불러옵니다. 다른 사람이 만든 프로젝트면 허락하지 마세요.",
        choices:[{says:/Yes, allow external/,then:"그 파일도 읽습니다."},{says:/No, disable external/,then:"그 파일 없이 시작합니다."}]},
    {runtime:"claude",name:"limit",has:["What do you want to do?","wait for limit to reset"],title:"Claude가 사용량 한도가 풀릴 때까지 어떻게 할지 묻습니다",
        text:"언제 풀리는지는 이 물음 위에 나옵니다.",
        choices:[{says:/Stop and wait for limit/,then:"일을 멈춥니다. 한도가 풀리면 다시 말하세요."},{says:/Wait here, then continue/,then:"세션을 켜 두면 한도가 풀릴 때 스스로 이어서 합니다.",rare:true},
            {says:/Upgrade your plan/,then:"요금제를 올리는 방법으로 이어집니다.",rare:true}]},
];
export type Opening = Pick<Question,"name" | "isLow" | "title"> & {text: string; /** Its first line on the screen, from 0. Missing: see `isLow`. */ from?: number};

/** A narrow terminal breaks the lines elsewhere. */
const plain = (screen: string) => screen.replace(/\s+/g," ");
/** The list of Claude, in words. Undefined: this is not the list that the question has. */
function keysFor(choices: readonly Choice[], lines: string[]) {
    // Below the question nothing else has the mark, unless its words are only part of a conversation.
    const marked = lines.map(l => /^\s*❯/.test(l)).lastIndexOf(true), bare = lines.map(l => l.replace(/^[\s❯]*(?:\d+\. )?/,""));
    if (marked < 0 || /^\s*❯\s*$/.test(lines[marked])) return undefined;
    const found = choices.flatMap(({says,then,rare}) => {
        const at = bare.findIndex(l => l.search(says) === 0);
        return at < 0 ? rare ? [] : [undefined] : [{at,then,label:says.exec(bare[at])![0]}];
    });
    if (!found.every(f => !!f)) return undefined;
    // What Enter does now comes first. It can end the program.
    return found.sort((a,b) => Number(b.at === marked) - Number(a.at === marked) || a.at - b.at)
        .map(({at,then,label}) => (at === marked ? "지금 Enter" : (at > marked ? "↓" : "↑") + " 키로 고르고 Enter") + " · ‘" + label + "’: " + then);
}
/** Nothing for wording that is not known: the question itself is still on the screen. */
export function openingQuestion(runtime: string, screen: string): Opening | undefined {
    const lines = screen.split("\n");
    for (const {name,title,text,isLow,has,choices,...q} of questions) {
        const isThere = (part: string) => has.every(words => typeof words === "string" ? part.includes(words) : words.test(part));
        if (q.runtime !== runtime || !isThere(plain(screen))) continue;
        if (runtime === "codex") return {name,title,text,isLow};
        // An earlier question can still stand above.
        const from = lines.map((_,i) => isThere(plain(lines.slice(i).join("\n")))).lastIndexOf(true), below = lines.slice(from);
        const keys = choices ? keysFor(choices,below) : below.some(l => /^\s*❯/.test(l)) ? undefined : [];
        if (keys) return {name,title,text:[text,...keys].join("\n"),from};
    }
    return undefined;
}
/** The list that Codex opens when the user wants to see the hooks first. */
export const listsHooks = (screen: string) => plain(screen).includes("Lifecycle hooks from config");
/** Whether this key answers the question about the hooks with a look at them first. Undefined: it does not answer it. */
export function wantsHooks(key: string, screen: string): boolean | undefined {
    if (key === "Enter") return /› ?1\. Review hooks/.test(plain(screen));
    return key === "1" ? true : ["2","3","Escape"].includes(key) ? false : undefined;
}
