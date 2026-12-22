import { looksSecret } from "../../dashboard/domain/index.js";

const longest = 60;
/** One short line without characters that change how the text around it is shown. */
export function cleanName(text: string, limit = longest) {
    const letters = [...text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g," ").trim()];
    return letters.length > limit ? letters.slice(0,limit - 1).join("").trimEnd() + "…" : letters.join("");
}

const kinds = "password|passwd|passphrase|passcode|secret|credential|token|(api|access|private)[ _-]?key|비밀번호|비번|암호|토큰";
const spoken = new RegExp(`(${kinds})s?["']?\\s*(is\\s|[:=]|은\\s|는\\s|이\\s|가\\s)\\s*\\S`,"i");
const count = (text: string, kind: RegExp) => text.match(kind)?.length ?? 0;
/** Something a generator wrote, not a person: long, and letters mixed with digits. Paths and names with dots are taken apart. */
const random = (word: string) => /^[\w+/=-]{24,}$/.test(word) && /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word)
    || word.split(/[^A-Za-z0-9]+/).some(part => part.length >= 16 && count(part,/\d/g) >= 3 && count(part,/[A-Za-z]/g) >= 3);
/** A single word like `hunter2!`. A prompt has more words, or no such mixture. */
const password = (line: string) => /^[\x21-\x7e]{8,}$/.test(line) && /\d/.test(line) && /[A-Za-z]/.test(line) && /[!@#$%^&*]/.test(line);

/** `later`: a command of the CLI itself says nothing about the work, so the next prompt is asked.
 *  No name: the line could hold a secret, and guessing which part of it would be wrong. */
export function nameFrom(line: string): {name?: string; later?: true} {
    const text = line.trim();
    if (!text || /^\/[\w:-]+(\s|$)/.test(text)) return {later:true};
    if (looksSecret(text) || spoken.test(text) || password(text) || text.split(/\s+/).some(random)) return {};
    const name = cleanName(text);
    return name ? {name} : {};
}
/** The first line of a text that CCC gives to a session itself. */
export const firstLine = (text: string) => text.replace(/^Delegated task:\n/,"").split("\n").find(l => l.trim())?.trim().slice(0,200) ?? "";
