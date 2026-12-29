import { isAutomatic } from "./automatic.js";

/** One key, one report of the terminal, or one mark around a pasted text. */
const parts = /\x1b[\]P_^X][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[M[^]{3}|\x1b\[[\d;:?<>=]*[ -/]*[@-~]|\x1bO[^]|\x1b\r|[^]/gu;
/** Keys that leave what is typed as it is: pages of the output, and the one that changes the mode of the CLI. */
const beside = /^\x1b\[(?:[56]~|Z|[IO])$/;
/** Keys for a new line in a text that is being written. */
const newLine = /^(?:\x1b\r|\n|\x1b\[13;\d+u|\x1b\[27;\d+;13~)$/;

/** What the user may have left unsent in the program of a terminal, as far as their keys tell. Whoever writes there for the user
 *  has to leave it alone. If the keys do not tell for certain, it counts as something. Texts are not kept, only how many characters there are. */
export class Composer {
    private count = 0;
    /** The first character. */
    private first = "";
    /** A backslash before Enter makes it a new line. */
    private escaped = false;
    private pasting = false;
    /** A command was sent, which may show a list to choose from. */
    private lists = false;
    /** When the user typed last. */
    at = 0;

    get holds(): boolean { return this.count > 0 || this.lists; }
    read(input: string, now: number) {
        if (isAutomatic(input)) return;
        for (const [key] of input.matchAll(parts)) {
            if (key === "\x1b[200~" || key === "\x1b[201~") this.pasting = key === "\x1b[200~";
            else if (this.pasting || newLine.test(key)) this.add(key);
            else if (beside.test(key) || isAutomatic(key)) continue;
            else if (key === "\r") this.enter();
            else if (key === "\x03") this.clear();
            else if (key === "\x1b") this.lists = false;
            else if (key === "\x7f" || key === "\b") this.count = Math.max(0,this.count - 1);
            // An arrow or a shortcut can bring back an earlier text or open something.
            else if (key < " " || key.length > 2) this.count = Infinity;
            else this.add(key);
            this.at = now;
        }
    }
    private add(key: string) {
        if (!this.count) this.first = key;
        this.count++;
        this.escaped = key === "\\";
    }
    private enter() {
        if (this.escaped) return this.add("\r");
        const isCommand = this.count > 0 && this.first === "/";
        this.clear();
        this.lists = isCommand;
    }
    clear() { this.count = 0; this.escaped = this.lists = false; }
}
