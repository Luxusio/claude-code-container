import { saidWords } from "../../slash/domain/index.js";

/** Files go to an agent as paths below the words of the user, so every CLI can read them and the conversation keeps them. */
const heading = "Attached files:";
export const withFiles = (text: string, paths: readonly string[]) => paths.length ? [text,...(text ? [""] : []),heading,...paths.map(p => "- " + p)].join("\n") : text;
export function filesIn(said: string): {text: string; paths: string[]} {
    const lines = said.split("\n"), at = lines.lastIndexOf(heading), paths = at < 0 ? [] : lines.slice(at + 1).map(l => l.slice(2));
    if (!paths.length || !lines.slice(at + 1).every(l => l.startsWith("- /") || /^- [A-Za-z]:\\/.test(l))) return {text:said,paths:[]};
    return {text:lines.slice(0,at).join("\n").trimEnd(),paths};
}
/** What the user said, without empty lines around it. Pasted code keeps the indentation of its first line. */
export const spoken = (text: string) => text.trimEnd().replace(/^(?:[^\S\n]*\n)+/,"");
/** The same words with the same files, also with what CCC put before a `/`, and wherever the copies lie that an agent reads. CCC names each file by a folder of its own. */
export function sameWords(said: string) {
    const {text,paths} = filesIn(saidWords(said.trim()));
    return [text.trim(),...paths.map(p => p.split(/[/\\]/).slice(-2).join("/"))].join("\n");
}
/** What a file may be called in the folder of CCC. Its own name stays readable. Without a dot at the end and without a "~1", as in the
 *  short names of Windows: Claude Code asks the user before it reads such a file, on every system. */
export function plainName(name: string) {
    const clean = name.replace(/\p{Cs}/gu,"_").normalize("NFC").replace(/[\x00-\x1f\x7f/\\:*?"<>|]|~(?=\d)/g,"_").replace(/^[.\s-]+|[.\s]+$/g,"");
    const dot = clean.lastIndexOf("."), end = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : "";
    // By whole characters: half of one gets another name on the disk. Most systems allow 255 bytes.
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    let stem = "", left = 255 - bytes(end);
    for (const letter of [...clean.slice(0,clean.length - end.length)].slice(0,60)) if ((left -= bytes(letter)) >= 0) stem += letter; else break;
    // The cut may leave one more dot or space at the end.
    return ((end ? stem : stem.replace(/[.\s]+$/,"")) || "file") + end;
}
export const nameOf = (path: string) => path.split(/[/\\]/).at(-1) ?? path;
export const isPicture = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);
