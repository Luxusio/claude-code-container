/** Digits that end in a consonant when they are read aloud: 영, 일, 삼, 육, 칠, 팔. Of these, 일·칠·팔 end in ㄹ. */
const closed = "013678", liquid = "178";
/** `shown` with the particle for the last sound of `word`: `closing` behind a consonant, `open` behind a vowel (and ㄹ for `으로`/`로`). Behind other letters nobody can tell. */
export function withParticle(word: string, closing: string, open: string, shown = word) {
    const last = word.slice(-1), code = last.charCodeAt(0) - 0xac00;
    const isToward = closing === "으로" && open === "로";
    if (last === "%") return shown + open;
    if (/\d/.test(last)) return shown + (isToward && liquid.includes(last) ? open : closed.includes(last) ? closing : open);
    if (code >= 0 && code <= 11171) return shown + (code % 28 && !(isToward && code % 28 === 8) ? closing : open);
    return shown + (isToward ? "(으)로" : closing + "(" + open + ")");
}
