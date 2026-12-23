import { readLiveRequest } from '../domain/live-control.mjs';
/** @typedef {import('../domain/live-control.mjs').LiveRequest} LiveRequest */
/** @typedef {import('../domain/live-control.mjs').LiveInput} LiveInput */

/** Pictures on their way to the viewer. A slow connection gets fewer pictures and never an old queue. */
const FRAMES_UNDERWAY = 2;
const WAITING_REQUESTS = 256;

/**
 * Lets a person watch and use one screen.
 * @param {import('../ports/live-control.mjs').LiveSource} source
 * @param {import('../ports/live-control.mjs').LiveViewer} viewer
 * @returns {import('../ports/live-control.mjs').LiveControl}
 */
export function createLiveControl(source, viewer) {
    let running = false, changed = false, capturing = false, working = false, sent = 0, shown = 0;
    /** @type {{width:number,height:number}} */
    let screen = { width: 0, height: 0 };
    /** @type {Promise<void>|undefined} */
    let stopping;
    /** @type {Promise<void>} */
    let work = Promise.resolve();
    /** @type {Exclude<LiveRequest,{type:'shown'}>[]} */
    const waiting = [];
    /** @type {Map<string,LiveInput>} */
    const held = new Map();

    async function capture() {
        if (capturing) return;
        capturing = true;
        try {
            while (running && changed && sent - shown < FRAMES_UNDERWAY) {
                changed = false;
                const frame = await source.capture();
                if (!frame || !running) continue;
                screen = frame.screen;
                viewer.frame(++sent, frame);
            }
        } catch { void stop('capture-failed'); }
        finally { capturing = false; }
    }

    /** @param {LiveInput} input */
    async function use(input) {
        // A release is remembered as soon as the press is tried: a failed press may still have taken effect.
        if (input.type === 'press') held.set(`button ${input.button}`, { ...input, type: 'release' });
        if (input.type === 'key' && input.down) held.set(`key ${input.key}`, { ...input, down: false });
        await source.input(input);
        if (input.type === 'release') held.delete(`button ${input.button}`);
        if (input.type === 'key' && !input.down) held.delete(`key ${input.key}`);
        if ('x' in input) for (const [name, release] of held) if (release.type === 'release') held.set(name, { ...release, x: input.x, y: input.y });
    }

    /** @param {Exclude<LiveRequest,{type:'shown'}>} request */
    async function perform(request) {
        if ('x' in request && (request.x >= screen.width || request.y >= screen.height)) {
            // The end of a drag outside the screen still has to let go of the button.
            if (request.type !== 'release') { viewer.event({ type: 'refused', reason: 'outside', request: request.type }); return; }
            request = { ...request, x: Math.min(request.x, screen.width - 1), y: Math.min(request.y, screen.height - 1) };
        }
        if (request.type === 'inspect') {
            if (!source.inspect) { viewer.event({ type: 'refused', reason: 'unsupported', request: 'inspect' }); return; }
            viewer.event({ type: 'spot', id: request.id, spot: await source.inspect(request.x, request.y) });
        } else if (request.type === 'answer') {
            if (!source.answer) { viewer.event({ type: 'refused', reason: 'unsupported', request: 'answer' }); return; }
            await source.answer(request.accept, request.text);
        } else if (request.type === 'resize') {
            if (!source.resize) { viewer.event({ type: 'refused', reason: 'unsupported', request: 'resize' }); return; }
            await source.resize({ width: request.width, height: request.height });
        } else await use(request);
    }

    async function performAll() {
        working = true;
        for (let request = waiting.shift(); running && request; request = waiting.shift()) {
            try { await perform(request); }
            catch { if (running) viewer.event({ type: 'refused', reason: 'failed', request: request.type }); }
        }
        working = false;
    }

    /** @param {string} reason */
    function stop(reason) {
        if (stopping) return stopping;
        running = false;
        waiting.length = 0;
        stopping = (async () => {
            await work;
            try { for (const release of held.values()) await source.input(release).catch(() => undefined); }
            finally {
                held.clear();
                await source.stop();
                viewer.event({ type: 'ended', reason });
            }
        })();
        return stopping;
    }

    return {
        async start() {
            running = true;
            screen = await source.start({
                changed() { changed = true; void capture(); },
                asks(question) { viewer.event({ type: 'question', question }); },
                ended(reason) { void stop(reason).catch(() => undefined); },
            });
            if (!running) return;
            viewer.event({ type: 'ready', kind: source.kind, ...screen, resize: Boolean(source.resize), inspect: Boolean(source.inspect) });
            changed = true;
            void capture();
        },
        receive(value) {
            if (!running) return;
            const request = readLiveRequest(value);
            if (!request) { viewer.event({ type: 'refused', reason: 'invalid', request: '' }); return; }
            if (request.type === 'shown') {
                if (request.frame > shown && request.frame <= sent) shown = request.frame;
                void capture();
                return;
            }
            const last = waiting.at(-1);
            if (request.type === 'move' && last?.type === 'move') waiting[waiting.length - 1] = request;
            // Letting go is never refused, otherwise a key or button would stay down.
            else if (waiting.length < WAITING_REQUESTS || request.type === 'release' || (request.type === 'key' && !request.down)) waiting.push(request);
            else { viewer.event({ type: 'refused', reason: 'busy', request: request.type }); return; }
            if (!working) work = performAll();
        },
        stop,
    };
}
