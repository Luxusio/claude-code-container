const initials = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"];
const vowels = "ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ ㅣ".split(" ");
const finals = " ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ".split(" ");

/** Korean syllables as the keys that write them. "프롲" on the way to "프로젝트" then already matches it. */
export const keys = (text: string) => text.normalize("NFC").toLowerCase().replace(/[가-힣]/g,syllable => {
    const n = syllable.charCodeAt(0) - 0xac00;
    return initials[Math.floor(n / 588)] + vowels[Math.floor(n % 588 / 28)] + finals[n % 28];
});

/** Whether the user means this text with what is typed in a search field. */
export const holds = (text: string, query: string) => keys(text).includes(keys(query));

/** Items that contain every word of the query, those whose name begins with it first. The order stays otherwise. */
export function search<T extends {label: string; hint: string}>(items: T[], query: string): T[] {
    const words = keys(query).split(/\s+/).filter(Boolean);
    if (!words.length) return items;
    const found = items.filter(item => { const text = keys(item.label + " " + item.hint); return words.every(word => text.includes(word)); });
    const front = (item: T) => keys(item.label).startsWith(words[0]);
    return [...found.filter(front),...found.filter(item => !front(item))];
}
