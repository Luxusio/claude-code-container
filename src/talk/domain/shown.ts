import { filesIn, nameOf, withFiles } from "./files.js";

export const shownLimits = {files:12,caption:300,kept:2000,pins:20,words:1000} as const;
/** A place in a picture, in percent from its left and its top, and what the user says about it. */
export interface Pin { x: number; y: number; text: string }
/** One file that a session gave the user. `id`: the folder of CCC's copy, the same wherever this file is shown again. */
export interface ShownFile { id: string; name: string; size: number }
/** Files that a session gave the user at one time. `by`: the session that gave them first, if this one only passes them on. */
export interface Shown { id: string; at: number; session: string; conversation?: string; caption?: string; files: ShownFile[]; by?: string }
export interface ShownState { shown: Shown[]; /** What the user said about pictures, by the ID of the file. */ pins: Record<string,Pin[]> }
export const nothingShown = (): ShownState => ({shown:[],pins:{}});

/** Names under which programs keep keys and sign-in data. An agent that shows one of them does so by mistake. */
const secret = [/^\.env(\..*)?$/i,/^\.(netrc|npmrc|pypirc|pgpass|git-credentials)$/i,/^id_(rsa|dsa|ecdsa|ed25519)/i,/\.(pem|key|p12|pfx|kdbx|jks|keystore)$/i,/^(\.?credentials|auth|secrets?)(\.(json|ya?ml|toml|ini|txt))?$/i];
const secretFolders = new Set([".git",".ssh",".aws",".azure",".gnupg",".kube",".docker",".claude",".codex",".gemini",".ccc"]);
export function mayShow(path: string) {
    const parts = path.split(/[/\\]/).filter(Boolean);
    return !parts.slice(0,-1).some(p => secretFolders.has(p.toLowerCase())) && !secret.some(s => s.test(parts.at(-1) ?? ""));
}

const heading = "Comments on the picture below. Each place is given from the left and from the top, and marked with its number in the second file:";
/** The user's words about places in a picture, for an agent. `marked`: a copy with the numbers drawn in, if there is one. */
export const withPins = (pins: readonly Pin[], picture: string, marked?: string) => withFiles([marked ? heading : heading.replace(", and marked with its number in the second file",""),
    ...pins.map((p,i) => `${i + 1}. [${Math.round(p.x)}%, ${Math.round(p.y)}%] ${p.text.replace(/\s+/g," ").trim()}`)].join("\n"),marked ? [picture,marked] : [picture]);
/** The same again, to draw it as the user made it. */
export function pinsIn(said: string): {picture: string; pins: Pin[]} | undefined {
    const {text,paths} = filesIn(said), [first,...lines] = text.split("\n");
    if (!first.startsWith("Comments on the picture below.") || !paths[0]) return undefined;
    const pins = lines.map(l => /^\d+\. \[(\d{1,3})%, (\d{1,3})%\] (.+)$/.exec(l));
    return pins.length && pins.every(p => p) ? {picture:paths[0],pins:pins.map(p => ({x:Number(p![1]),y:Number(p![2]),text:p![3]}))} : undefined;
}
export const markedName = (name: string) => { const plain = nameOf(name), dot = plain.lastIndexOf("."); return (dot > 0 ? plain.slice(0,dot) : plain) + " (표시).png"; };
