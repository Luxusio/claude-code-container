/** The door of a computer that may be used from others: one TCP port. Below the ports that systems hand out by themselves. */
export const usualPort = 28620;

/** Without letters and digits that look alike. */
const letters = "23456789ABCDEFGHJKMNPQRSTUVWXYZ", codeLength = 8;
export const codeLivesMs = 10 * 60_000;
/** `pick`: a random number from 0 up to, not including, its argument. */
export const newCode = (pick: (below: number) => number) => Array.from({length:codeLength},() => letters[pick(letters.length)]).join("");
export const shownCode = (code: string) => code.slice(0,4) + "-" + code.slice(4);
/** What the user typed, in any letter case, with or without the dash. */
export function readCode(text: string): string | undefined {
    const code = text.toUpperCase().replace(/[\s-]/g,"");
    return code.length === codeLength && [...code].every(c => letters.includes(c)) ? code : undefined;
}

export interface Address { host: string; port: number }
/** A name or an IP address, with a port if it is not the usual one. */
export function readAddress(text: string): Address | undefined {
    const typed = text.trim();
    const [,six,,four,port] = /^(?:\[([0-9a-f:.%\w]+)\]|(([^\s,:/@\\[\]]+)))(?::(\d{1,5}))?$/i.exec(typed) ?? [];
    // An IPv6 address without brackets has no port.
    const host = six ?? four ?? (/^[0-9a-f:.]+(%\w+)?$/i.test(typed) && typed.split(":").length > 2 ? typed : undefined);
    const at = port === undefined ? usualPort : Number(port);
    // Some systems take fewer numbers for an address too, but whoever types them has left something out.
    if (four && /^[\d.]+$/.test(four) && !(four.split(".").length === 4 && four.split(".").every(part => part !== "" && Number(part) < 256))) return undefined;
    return host && host.length <= 253 && at > 0 && at < 65536 ? {host,port:at} : undefined;
}
export const showAddress = ({host,port}: Address) => port === usualPort ? host : (host.includes(":") ? "[" + host + "]" : host) + ":" + port;

/** What a project of another computer does, as the side bar marks it. */
export type Mark = "working" | "waiting";
export interface RemoteProject { id: string; name: string; mark?: Mark; /** None of its folders can be used now. */ missing?: true }
/** A session without a project. */
export interface RemoteSession { project: string; id: string; title: string; mark?: Mark }
/** What a computer tells those that may use it. They can run another version of CCC: fields are only ever added. */
export interface Overview { name: string; projects: RemoteProject[]; recent: RemoteSession[] }

/** `connecting`: not tried yet. `away`: it does not answer, and CCC goes on trying. `removed`: it no longer lets this computer in. */
export type LinkState = "connecting" | "connected" | "away" | "removed";
export { localPage, nameOfPage, nameOfPrograms } from "./local-page.js";
