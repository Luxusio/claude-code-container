type Text = HTMLInputElement | HTMLTextAreaElement;
/** Only what was typed, and never a password. It stays in this page and is gone with it. */
const texts = (box: Element) => [...box.querySelectorAll<Text>("input,textarea")].filter(e => e.tagName === "TEXTAREA" || ["text","search","url","email"].includes(e.type));
const drafts = new Map<string,{start: string; value: string}[]>();
/** Tells of each dialog that is open whether the user has typed something in it. */
const writing = new Set<() => boolean>();
/** Whether words in an open dialog would be gone with the page. */
export const isTyping = () => [...writing].some(has => has());

/** A value that the dialog has filled in by itself meanwhile is its `defaultValue`, and nothing that was typed. */
const typed = (e: Text, start: string) => e.defaultValue && e.value === e.defaultValue ? start : e.value;
/** Keeps what the user typed in a dialog that was left by accident, for example with a click beside it. The same dialog gets it back,
 *  if it begins with the same values. `about`: what the dialog is about, because one for another thing can have the same title.
 *  `keep(false)`: the user is done with it. */
export const draftOf = (about: string) => (title: string, box: Element) => {
    const name = JSON.stringify([title,about]);
    const first = texts(box), start = first.map(e => e.value), kept = drafts.get(name);
    drafts.delete(name);
    if (kept?.length === start.length && kept.every((k,i) => k.start === start[i])) for (const [i,e] of first.entries()) {
        if (kept[i].value === e.value) continue;
        e.value = kept[i].value;
        e.dispatchEvent(new Event("input",{bubbles:true}));
    }
    // A dialog may show more fields later. Those of its beginning are still there or have the value they had.
    const words = () => first.map((e,i) => ({start:start[i],value:typed(e,start[i])})), has = () => words().some(e => e.value !== e.start);
    writing.add(has);
    return (keep: boolean) => {
        writing.delete(has);
        if (keep && has()) drafts.set(name,words());
    };
};
