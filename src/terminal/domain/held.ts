/** In the environment of every program whose terminal CCC holds. */
export const heldVariable = "CCC_HELD";

const print = new Set(["-p","--print","-v","-V","--version","-h","--help"]);
/** Whether a tool that starts with these words stays open. One that prints something and ends is no session. */
export const staysOpen = (tool: string, words: readonly string[]) =>
    !words.some(word => print.has(word)) && !(tool === "codex" && ["exec","e","review"].includes(words[0])) && !(tool === "opencode" && words[0] === "run");
