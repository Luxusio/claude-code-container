/** A screenshot of an iPhone counts in pixels; Appium counts gestures and the description of a screen in points.
 * Whoever uses a tool works with the pixels of the screenshot everywhere, as on every other device. */

export const IOS_SCREEN_INFO = Object.freeze({ script: "mobile: deviceScreenInfo", args: Object.freeze([]) });
const REMEMBERED_SESSIONS = 32;

/** @param {unknown} value @returns {number} */
function longerSide(value) {
    if (!value || typeof value !== "object") return 0;
    const { width, height } = /** @type {{width?:unknown,height?:unknown}} */ (value);
    return Math.max(Number(width) || 0, Number(height) || 0);
}
/** The longer sides are compared, because a turned screen may be described either way. The scale that the
 * phone itself names is not that of its screenshots on every model.
 * @param {unknown} info @param {unknown} picture The size of a screenshot. @returns {number|null} */
export function iosPixelsPerPoint(info, picture) {
    const screen = info && typeof info === "object" ? /** @type {{screenSize?:unknown,scale?:unknown}} */ (info) : {};
    const points = longerSide(screen.screenSize);
    const scale = points ? longerSide(picture) / points : Number(screen.scale);
    return scale >= 1 && scale <= 8 ? scale : null;
}

/** Finds the scale of a session once.
 * `describing`: the scale is for a description only, so the one that the phone names will do when it refuses a picture.
 * @returns {(session:string|undefined, read:{info:()=>Promise<unknown>,picture:()=>Promise<unknown>}, describing?:boolean) => Promise<number>} */
export function createIosScreenScales() {
    /** @type {Map<string,number>} */
    const known = new Map();
    return async (session, read, describing = false) => {
        const before = session && known.get(session);
        if (before) return before;
        const info = await read.info();
        /** @type {unknown} */
        let picture;
        try { picture = await read.picture(); }
        catch (error) {
            const named = describing && info && typeof info === "object" ? iosPixelsPerPoint({ scale: /** @type {{scale?:unknown}} */ (info).scale }, null) : null;
            if (named) return named;
            throw error;
        }
        const scale = iosPixelsPerPoint(info, picture);
        if (!scale) throw new Error("The size of the iPhone's screen could not be read, so the place on it is not known. Try again.");
        if (session) {
            if (known.size >= REMEMBERED_SESSIONS) known.clear();
            known.set(session, scale);
        }
        return scale;
    };
}

/** @template {object} Place @param {Place} place @param {number} scale @returns {Place} */
export function iosPlaceInPoints(place, scale) {
    return /** @type {Place} */ (Object.fromEntries(Object.entries(place).map(([key, value]) =>
        [key, /^[xy][12]?$/.test(key) && typeof value === "number" ? value / scale : value])));
}
/** The places and sizes in the description of a screen. In a text a quotation mark is written as &quot;.
 * @param {unknown} source @param {number} scale */
export function iosSourceInPixels(source, scale) {
    return typeof source !== "string" ? source
        : source.replace(/(\s(?:x|y|width|height)=")(-?\d+(?:\.\d+)?)(?=")/g, (_whole, name, value) => `${name}${Math.round(Number(value) * scale)}`);
}
