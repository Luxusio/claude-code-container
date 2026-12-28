import { looksSecret } from "../../dashboard/domain/index.js";

const longest = 60;
/** One short line without characters that change how the text around it is shown. */
export function cleanName(text: string, limit = longest) {
    const letters = [...text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g," ").trim()];
    return letters.length > limit ? letters.slice(0,limit - 1).join("").trimEnd() + "…" : letters.join("");
}

const kinds = "password|passwd|passphrase|passcode|secret|credential|token|(?:api|access|private)[ _-]?key|\\bpin\\b|비밀번호|비번|암호|토큰|핀번호";
const keyword = new RegExp(`(?:${kinds})(?:s(?![a-z]))?["'\`]?`,"gi");
/** `password: x`, whatever x is. */
const given = /^\s*[:=]\s*\S/;
/** The whole rest of the line says what it is: `는 hunter 야`, ` is swordfish`. */
const stated = /^(?:[은는이가]|\s+is)\s+[\x21-\x7e]+\s*(?:이?야|입니다|이?에요|예요)?[.!]?$/i;
/** Words between a keyword and its value. */
const linking = /^(?:[은는이가을를로도]|으로|is|are|was|for|to|of|the|now|as|\/)$/i;
/** Names of work that mix letters and digits as well: versions, algorithms, durations, sizes and files. */
const usual = new RegExp("^(?:" + [
    "v\\d[\\d.]*","(?:sha|aes|md|utf|base|[ehpr]s|x|ed|argon|oauth|http|tls|h)-?\\d[\\d.]*","i18n|k8s|2fa",
    "\\d+(?:ms|[smhdkx]|min|[kmg]b|px|st|nd|rd|th)","[\\w./@-]+\\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|md|json|ya?ml|sh|css|html|sql|swift|cpp|toml)(?::\\d+)*",
].join("|") + ")$","i");
const issueKey = /^[A-Z][A-Z0-9]+-\d+$/;
const email = /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/;
const letter = /\p{L}/u;
/** A word that somebody could have chosen as a password. A particle behind it does not count. */
function chosen(word: string) {
    const core = word.replace(/^["'`([{<]+|["'`)\]}>.,!?:;]+$/g,"").replace(/(?<=[\x21-\x7e])[가-힣]+$/,"");
    if (usual.test(core) || issueKey.test(core) || email.test(core)) return false;
    return /^\d{4,}$/.test(core) || letter.test(core) && /[\d!@#$%^&*]/.test(core);
}
const near = (text: string) => text.split(/\s+/).filter(word => word && !linking.test(word));
/** A keyword with a value beside it. A keyword alone is ordinary work, such as a login page. */
const spoken = (line: string) => [...line.matchAll(keyword)].some(match => {
    const before = line.slice(0,match.index), after = line.slice(match.index + match[0].length);
    return given.test(after) || stated.test(after) || [...near(before).slice(-1),...near(after).slice(0,2)].some(chosen);
});
const login = /(?:login|로그인|계정|account)[가-힣]*\s+[\w.@-]+\s*\/\s*(\S+)/i;
const attached = /(?:^|\s)-p(\S+)/;
const options = [
    /(?:^|\s)(?:-u\s*|--user[ =])[^\s:/]*[a-z][^\s:]*:\S/i,
    /\b(?:mysql|mariadb)\w*\s(?:.*\s)?-p\S/i,
    /\bsshpass\s+-p/i,
    /--(?:pass|password|passwd|token|secret)\s+[\x21-\x7e]/i,
];
/** The ways in which a command takes a password. */
function commanded(line: string) {
    const user = login.exec(line)?.[1], value = attached.exec(line)?.[1];
    return options.some(o => o.test(line)) || !!user && chosen(user) || !!value && letter.test(value) && chosen(value);
}
const count = (text: string, kind: RegExp) => text.match(kind)?.length ?? 0;
/** Something a generator wrote, not a person: long, and letters mixed with digits. Paths and names with dots are taken apart. */
const random = (word: string) => /^[\w+/=-]{24,}$/.test(word) && /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word)
    || word.split(/[^A-Za-z0-9]+/).some(part => part.length >= 16 && count(part,/\d/g) >= 3 && count(part,/[A-Za-z]/g) >= 3);
/** A single word like `hunter2!`. A prompt has more words, or no such mixture. */
const password = (line: string) => /^[\x21-\x7e]{8,}$/.test(line) && /\d/.test(line) && /[A-Za-z]/.test(line) && /[!@#$%^&*]/.test(line);

/** The line that CCC writes above a task that one session gives to another. */
export const delegatedLine = "Delegated task:";
/** Undefined: this line gives no name, and the next prompt may. A command of the CLI itself says nothing about the work.
 *  A line that could hold a secret is not used at all, because guessing which part of it is secret would be wrong. */
export function nameFrom(line: string): string | undefined {
    // Far more than a name shows. A prompt can be one line of any length.
    const text = line.trim().slice(0,1000);
    if (!text || text === delegatedLine || /^\/[\w:-]+(\s|$)/.test(text)) return undefined;
    if (looksSecret(text) || spoken(text) || commanded(text) || password(text) || text.split(/\s+/).some(random)) return undefined;
    return cleanName(text) || undefined;
}
/** The first line of a text that CCC gives to a session itself. */
export const firstLine = (text: string) => (text.startsWith(delegatedLine + "\n") ? text.slice(delegatedLine.length) : text)
    .split("\n").find(l => l.trim())?.trim().slice(0,200) ?? "";
