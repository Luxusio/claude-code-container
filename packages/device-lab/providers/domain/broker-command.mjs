/** Whether a process on a broker's port was started as this broker.
 * Linux tells the arguments one by one and Windows quotes them. macOS only joins them with spaces, so there
 * the line is compared with the one that the expected program would have.
 * @typedef {{commandLine?:string|null,arguments?:readonly string[]|null}} ObservedCommand */

/** `node`, or the name a version manager or a distribution gives it, such as `node-24` or `nodejs`.
 * @param {string} path @param {string|undefined} ownNode */
const isNode = (path,ownNode) => /(?:^|\/)node(?:js)?(?:-?v?\d+(?:\.\d+)*)?(?:\.exe)?$/.test(plain(path))
    || ownNode !== undefined && plain(path) === plain(ownNode);
/** @param {string} value */
const plain = value => value.replace(/["']/g,'').replace(/\\/g,'/').toLowerCase();
const serve = ['devices','broker','serve'];

/** @param {readonly string[]} options @param {number} port */
function servesPort(options,port) {
    const at = options.indexOf('--port');
    return at >= 0 && options[at+1] === String(port) || options.includes(`--port=${port}`);
}
/** @param {readonly string[]} options */
const isServe = options => serve.every((word,index) => options[index]?.toLowerCase() === word);

/** @param {ObservedCommand} observed @param {number} port
 * @param {string|readonly string[]|null|undefined} expectedCliPath @param {string} [ownNode] */
export function isBrokerServeCommand(observed,port,expectedCliPath,ownNode) {
    const line = observed.commandLine?.trim() ?? '';
    const expected = !expectedCliPath ? [] : typeof expectedCliPath === 'string' ? [expectedCliPath] : expectedCliPath;
    const words = observed.arguments?.length ? [...observed.arguments]
        : Array.from(line.matchAll(/"([^"]*)"|'([^']*)'|([^\s]+)/g),match => match[1] ?? match[2] ?? match[3]);
    if (expected.length) {
        if (words.length > 1 && isNode(words[0],ownNode) && expected.some(path => plain(path) === plain(words[1]))
            && isServe(words.slice(2)) && servesPort(words.slice(5),port)) return true;
        if (observed.arguments?.length) return false;
        return expected.some(path => {
            const script = ` ${path} ${serve.join(' ')} `, at = line.indexOf(script);
            return at > 0 && isNode(line.slice(0,at),ownNode) && servesPort(line.slice(at+script.length).split(/\s+/),port);
        });
    }
    const at = words.findIndex((_,index) => isServe(words.slice(index)));
    return at > 0 && servesPort(words.slice(at+3),port)
        && words.slice(0,at).some(word => /(?:^|\/)(?:ccc(?:\.cmd|\.exe)?|index\.js)$/.test(plain(word)));
}
