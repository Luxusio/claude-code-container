const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

/** Whether the XML of a screen shows the text. In the XML a sign such as & is written as &amp;. */
export function sourceShowsText(source: string, text: string): boolean {
    return source.includes(text) || source.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (whole, hex, decimal, name) => {
        if (name) return NAMED[String(name).toLowerCase()];
        const code = hex ? parseInt(hex, 16) : Number(decimal);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }).includes(text);
}
