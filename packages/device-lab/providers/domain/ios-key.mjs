/** What the keyboard of an iPhone understands for the keys that are no characters. */
/** @type {Readonly<Record<string, string>>} */
const NAMED = {
    enter: "\n", return: "\n", tab: "\t", space: " ", backspace: "\b", delete: "\b", forwarddelete: "\x7f", escape: "\x1b", esc: "\x1b",
    // The same keys as WebDriver writes them.
    "\ue003": "\b", "\ue004": "\t", "\ue006": "\n", "\ue007": "\n", "\ue00c": "\x1b", "\ue00d": " ", "\ue017": "\x7f",
};

/** An iPhone types whatever it is sent, so the name of a key has to become the key.
 * @param {unknown} key @returns {{text:string}|{error:string}} */
export function iosKeyText(key) {
    const name = String(key);
    const named = name.toLowerCase();
    if (Object.hasOwn(NAMED, named)) return { text: NAMED[named] };
    if ([...name].length === 1) return { text: name };
    return { error: `An iPhone or iPad cannot press this key: ${name}. Use one character, Enter, Tab, Space, Backspace, Delete, ForwardDelete or Escape. mobile_type_text types words.` };
}
