import { isCodexSubcommand, isCodexValueOption } from "../../tooling/domain/tool-registry.js";

/** In the environment of every program whose terminal CCC holds. */
export const heldVariable = "CCC_HELD";

const help = ["-h","--help"], version = ["-V","--version"], print = ["-p","--print"];
/** Options after which a tool prints something and ends. The same letter means something else elsewhere: -p names a profile in Codex. */
const printing = new Map<string,ReadonlySet<string>>([["codex",new Set([...help,...version])]]);
const usual: ReadonlySet<string> = new Set([...help,...version,...print,"-v"]);
/** First words that are commands about the tool itself, from the help of each one. Any other first word begins a conversation or continues one. */
const managing = new Map<string,ReadonlySet<string>>([
    ["claude",new Set(["accept-program","auth","auto-mode","config","doctor","gateway","import","install","kill","logs","mcp","migrate-installer","plugin","plugins",
        "purge","respawn","rm","setup-token","stop","ultrareview","update","upgrade"])],
    ["gemini",new Set(["extension","extensions","hook","hooks","mcp","skill","skills","update"])],
    ["opencode",new Set(["acp","agent","auth","completion","db","debug","export","github","import","mcp","models","plugin","pr","providers","run","serve","session","stats","uninstall","upgrade","web"])],
    ["agy",new Set(["update"])],
]);

/** The command among the words for Codex, which may follow options. */
function codexCommand(words: readonly string[]) {
    for (let i = 0; i < words.length; i++) {
        if (words[i] === "--") return undefined;
        if (!words[i].startsWith("-")) return isCodexSubcommand(words[i]) ? words[i] : undefined;
        if (isCodexValueOption(words[i])) i++;
    }
    return undefined;
}
/** Whether a tool that starts with these words opens a conversation. One that prints something and ends is no session. */
export function staysOpen(tool: string, words: readonly string[]) {
    const end = words.indexOf("--"), options = end < 0 ? words : words.slice(0,end), ends = printing.get(tool) ?? usual;
    if (options.some(word => ends.has(word))) return false;
    if (tool !== "codex") return !managing.get(tool)?.has(words[0]);
    const command = codexCommand(words);
    return command === undefined || command === "resume" || command === "fork";
}
