/** Digits that end in a consonant when they are read aloud: 영, 일, 삼, 육, 칠, 팔. */
const closed = "013678";
/** `shown` with the particle for the last sound of `word`: `closing` behind a consonant, `open` behind a vowel. Behind other letters nobody can tell. */
export function withParticle(word: string, closing: string, open: string, shown = word) {
    const last = word.slice(-1), code = last.charCodeAt(0) - 0xac00;
    if (/\d/.test(last)) return shown + (closed.includes(last) ? closing : open);
    return shown + (code >= 0 && code <= 11171 ? code % 28 ? closing : open : closing + "(" + open + ")");
}
