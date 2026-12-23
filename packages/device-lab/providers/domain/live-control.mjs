/** @typedef {'left'|'middle'|'right'} LiveButton */
/** @typedef {{type:'move',x:number,y:number}
 * | {type:'press'|'release',x:number,y:number,button:LiveButton}
 * | {type:'wheel',x:number,y:number,dx:number,dy:number}
 * | {type:'key',down:boolean,key:string}
 * | {type:'text',text:string}} LiveInput */
/** @typedef {LiveInput
 * | {type:'shown',frame:number}
 * | {type:'inspect',id:number,x:number,y:number}
 * | {type:'answer',accept:boolean,text:string}
 * | {type:'resize',width:number,height:number}} LiveRequest */

export const LIVE_TEXT_LIMIT = 4096;
export const LIVE_SIZE_LIMIT = 8192;
/** Scroll steps of one message. A step is one notch of a mouse wheel. */
export const LIVE_WHEEL_LIMIT = 50;

const BUTTONS = ['left', 'middle', 'right'];
/** @type {Readonly<Record<string,readonly string[]>>} */
const FIELDS = {
    move: ['x', 'y'], press: ['x', 'y', 'button'], release: ['x', 'y', 'button'],
    wheel: ['x', 'y', 'dx', 'dy'], key: ['down', 'key'], text: ['text'],
    answer: ['accept', 'text'], shown: ['frame'], inspect: ['id', 'x', 'y'], resize: ['width', 'height'],
};
/** @param {unknown} value @param {number} minimum @param {number} maximum */
const integer = (value, minimum, maximum) => typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum;

/** Reads one request of the viewer. Coordinates are pixels of the whole picture.
 * @param {unknown} value @returns {LiveRequest|null} */
export function readLiveRequest(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const request = /** @type {Record<string,unknown>} */ (value);
    if (typeof request.type !== 'string' || !Object.hasOwn(FIELDS, request.type)) return null;
    const fields = FIELDS[request.type];
    if (Object.keys(request).length !== fields.length + 1 || !fields.every(name => Object.hasOwn(request, name))) return null;
    /** @type {Record<string,(field:unknown)=>boolean>} */
    const valid = {
        x: field => integer(field, 0, LIVE_SIZE_LIMIT - 1), y: field => integer(field, 0, LIVE_SIZE_LIMIT - 1),
        button: field => typeof field === 'string' && BUTTONS.includes(field),
        dx: field => integer(field, -LIVE_WHEEL_LIMIT, LIVE_WHEEL_LIMIT), dy: field => integer(field, -LIVE_WHEEL_LIMIT, LIVE_WHEEL_LIMIT),
        down: field => typeof field === 'boolean', accept: field => typeof field === 'boolean',
        key: field => typeof field === 'string' && field.length > 0 && field.length <= 32,
        text: field => typeof field === 'string' && field.length <= LIVE_TEXT_LIMIT && (field.length > 0 || request.type === 'answer'),
        frame: field => integer(field, 1, Number.MAX_SAFE_INTEGER), id: field => integer(field, 1, Number.MAX_SAFE_INTEGER),
        width: field => integer(field, 1, LIVE_SIZE_LIMIT), height: field => integer(field, 1, LIVE_SIZE_LIMIT),
    };
    return fields.every(name => valid[name](request[name])) ? /** @type {LiveRequest} */ (/** @type {unknown} */ (request)) : null;
}
