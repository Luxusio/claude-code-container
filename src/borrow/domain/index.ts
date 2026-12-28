/** A Chrome of its own in which the user has signed in. CCC keeps its folder on the computer. */
export interface Browser { id: string; name: string; /** Where its sign-in window opens. */ address: string; at: number;
    /** Which projects open what in it without a question. */ agreed: {project: string; address: string}[] }
/** A phone of the user. `serial`: how it is known again when the cable is in. */
export interface Phone { id: string; name: string; serial: string; at: number; agreed: Browser["agreed"]; /** Apps that agents put on it. */ own: {app: string; first: string}[] }
/** What an agent has or asked for. It is written down only to tell the agent after a sudden end that it has nothing any more. */
export interface Note { session: string; project: string; browser: string }

export const actions = ["tap","type","key","choose","scroll","back","answer"] as const;
/** `ref`: a place of the page as `see` named it. `text`: what to type, the key, the option, "up" or "down", "yes" or "no". */
export interface Step { do: typeof actions[number]; ref?: string; text?: string }
/** One step as the user sees it before they decide. `at`: its place in a picture, in percent. */
export interface Planned { do: Step["do"]; name?: string; text?: string; at?: {picture: number; x: number; y: number; width: number; height: number} }

/** Undefined for what is no address of a web page. A user name in it could make another site look like the one that is meant. */
export function siteOf(address: string): string | undefined {
    if (!URL.canParse(address)) return undefined;
    const {protocol,origin,username,password} = new URL(address);
    return (protocol === "http:" || protocol === "https:") && !username && !password ? origin : undefined;
}
/** Users write addresses without https. */
export const complete = (address: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : (/^(localhost|127\.|\[::1\])/i.test(address) ? "http://" : "https://") + address;

/** What the user agrees to in order to have apps of the agent on their phone. Instead of the name of an app. */
export const testPlace = "test";

/** Addresses can carry what signs somebody in, so only the names of what they carry are left. */
export const bare = (address: string) => address.replace(/\/\/[^/?#]*@/,"//").replace(/([?&#;][^=&#?;]*)=[^&#;]*/g,"$1=…");
/** These would hand over or replace what the user copied, and the card cannot show that. */
export const isClipboard = (key: string) => /^(?:(?:Control|Meta|ControlOrMeta|Shift|Alt)\+)*(?:Control|Meta|ControlOrMeta)\+(?:Shift\+|Alt\+)*(?:[cxv]|Key[CXV]|Insert)$|Shift\+(?:Insert|Delete)$|^(?:Copy|Cut|Paste)$/i.test(key);

/** Looking around changes nothing, so nobody is asked. */
export const isLooking = (steps: Step[]) => steps.every(s => s.do === "scroll");
const needsRef = new Set<Step["do"]>(["tap","type","choose"]), needsText = new Set<Step["do"]>(["type","key","choose","scroll","answer"]);
/** Why these steps cannot be carried out, whatever the page shows. */
export function wrongIn(steps: Step[]): string | undefined {
    for (const [i,{do:action,ref,text}] of steps.entries()) {
        const where = "Step " + (i + 1) + ": ";
        if (needsRef.has(action) && !ref) return where + action + " needs the ref of a place on the page.";
        if (needsText.has(action) && text === undefined) return where + action + " needs text.";
        if (action === "scroll" && text !== "up" && text !== "down") return where + "scroll goes \"up\" or \"down\".";
        if (action === "answer" && text !== "yes" && text !== "no") return where + "answer is \"yes\" or \"no\".";
    }
    return undefined;
}
/** A name that no other device has. */
export function nameFor(base: string, taken: string[]) {
    for (let i = 1;; i++) { const name = i === 1 ? base : base + " " + i; if (!taken.includes(name)) return name; }
}
