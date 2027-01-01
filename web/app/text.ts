/** Cuts `text` to at most `max` UTF-16 code units without splitting a surrogate pair. */
export function clipText(text: string, max: number): string {
    if (max <= 0) return "";
    if (text.length <= max) return text;
    let end = max;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
    return text.slice(0,end);
}
