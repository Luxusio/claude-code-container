import { input } from "../atoms/input";
import { mark } from "../element";
import { suggest } from "./suggest";

/** What people write for a time of the day, as `HH:MM`: 9, 930, 9:30, 오후 3시, 오후 3시 20분. Nothing if it is none. */
export function timeOf(text: string): string | undefined {
    const found = /^(오전|오후)?\s*(\d{1,2})(?:\s*:\s*(\d{1,2})|(\d{2})|\s*시(?:\s*(\d{1,2})\s*분?)?)?$/.exec(text.trim());
    if (!found) return undefined;
    const [,half,first,colon,joined,words] = found, minute = Number(colon ?? joined ?? words ?? 0);
    let hour = Number(first);
    if (half && (hour < 1 || hour > 12)) return undefined;
    if (half) hour = hour % 12 + (half === "오후" ? 12 : 0);
    return hour > 23 || minute > 59 ? undefined : String(hour).padStart(2,"0") + ":" + String(minute).padStart(2,"0");
}
const halves = Array.from({length:48},(_,i) => ({value:String(i >> 1).padStart(2,"0") + ":" + (i % 2 ? "30" : "00")}));
/** A time of the day, written or chosen from every half hour. `oninput` gets only whole times. What is no time goes back to the last one. */
export function clock({value = "",label,oninput}: {value?: string; label?: string; oninput?(value: string): void} = {}) {
    let last = value;
    const tell = (next?: string) => { if (next !== undefined && next !== last) { last = next; oninput?.(next); } };
    const made: HTMLInputElement = input({value,max:12,placeholder:"09:00",...(label ? {label} : {}),oninput(text) {
        const trimmed = text.trim(), next = timeOf(trimmed);
        mark(made,"aria-invalid",undefined);
        // One digit after a colon or 시 (e.g. "12:3", "오후 3시 2"), bare 오전/오후 1–3 digits (e.g. "오전 1", "오후 12", "오후 123"), or a short hour may still be mid-typing.
        if (next !== undefined && trimmed.length > 3 && !/(?::|시)\s*\d$|^(?:오전|오후)\s*\d{1,3}$/.test(trimmed)) tell(next);
    }});
    made.classList.add("ui-clock");
    made.addEventListener("change",() => { tell(timeOf(made.value)); made.value = last; });
    suggest(made,() => halves,{all:true,near:timeOf});
    return made;
}
