/** What a program recorded about a process, and whether a living one is still that process.
 *
 * `startToken` names the start of the process in the wording of its platform:
 *   `linux:<clock ticks since boot>`, `windows:<UTC, seven digits>`, `utc:<ps lstart, C locale, UTC>`.
 * Records of older versions on macOS have `ps:<lstart>` instead, worded in the locale and time zone of
 * whoever wrote them. `stable` is the hash of start and command in the fixed wording.
 *
 * There are three answers. A process counts as another one only if its start proves that. What cannot be
 * told stays "unknown", and nobody may end a process or take over a lock on it.
 * @typedef {{pid:number,startToken:string,commandHash:string,stable?:string}} ProcessRecord
 * @typedef {'same'|'different'|'unknown'} StartRelation
 * @typedef {'match'|'mismatch'|'unavailable'} RecordRelation */

/** Stands for the command of a process that this user may not look into. It equals no recorded one. */
export const unreadableCommand = 'unreadable';

/** @param {unknown} value @returns {Partial<ProcessRecord>|null} */
const recordOf = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
/** @param {unknown} pid @returns {pid is number} */
export const validPid = pid => typeof pid === 'number' && Number.isInteger(pid) && pid > 0;

const psToken = /^(?:ps|utc):/;
// Windows lists when a process was made to the microsecond, and tells its start to a tenth of that.
const windowsToken = /^(windows:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z?$/;
/** @param {string} token */
function windowsMicroseconds(token) {
    const parts = windowsToken.exec(token);
    return parts ? `${parts[1]}.${(parts[2] ?? '').padEnd(6,'0').slice(0,6)}` : null;
}
/** No time zone and no locale changes the seconds.
 * @param {string} token */
const seconds = token => /\d{1,2}:\d{2}:(\d{2})(?!\d)/.exec(token)?.[1] ?? null;

/** @param {string} token */
const family = token => /^[a-z]+:/.exec(token)?.[0] ?? '';

/** Whether two start tokens of one PID name the same start.
 * @param {unknown} left @param {unknown} right @returns {StartRelation} */
export function relateStartTokens(left,right) {
    if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) return 'unknown';
    if (left === right) return 'same';
    if (psToken.test(left) && psToken.test(right)) {
        if (left.startsWith('utc:') && right.startsWith('utc:')) return 'different';
        const one = seconds(left), other = seconds(right);
        return one !== null && other !== null && one !== other ? 'different' : 'unknown';
    }
    const one = windowsMicroseconds(left), other = windowsMicroseconds(right);
    if (one !== null && other !== null) return one === other ? 'same' : 'different';
    return family(left) === family(right) ? 'different' : 'unknown';
}

/** For records whose own start and command are in the wording of whoever wrote them.
 * @param {Partial<ProcessRecord>} record @param {Partial<ProcessRecord>} live */
const sameFixedWording = (record,live) => !(record.startToken?.startsWith('utc:') && live.startToken?.startsWith('utc:'))
    && typeof record.stable === 'string' && record.stable !== '' && record.stable === live.stable;

/** Same PID and start, whatever program runs: a launcher runs the final program in its own place.
 * @param {unknown} expected @param {unknown} current @returns {StartRelation} */
export function relateProcessStart(expected,current) {
    const record = recordOf(expected), live = recordOf(current);
    if (!record || !live || !validPid(record.pid) || !validPid(live.pid)) return 'unknown';
    if (record.pid !== live.pid) return 'different';
    const start = relateStartTokens(record.startToken,live.startToken);
    return start === 'unknown' && sameFixedWording(record,live) ? 'same' : start;
}

/** Whether the same program runs in the same process.
 * @param {unknown} expected @param {unknown} current */
export function sameProcessRecord(expected,current) {
    const record = recordOf(expected), live = recordOf(current);
    if (!record || !live || relateProcessStart(record,live) !== 'same') return false;
    return typeof record.commandHash === 'string' && record.commandHash === live.commandHash
        || sameFixedWording(record,live);
}

/** The answer for whoever wants to end the recorded process: only a match permits it.
 * A process with the same start and another command counts as a mismatch here, because the start is as
 * coarse as a second on macOS. It is no proof that the recorded one ended, see `recordedProcessEnded`.
 * @param {unknown} expected @param {unknown} current @returns {RecordRelation} */
export function compareProcessRecords(expected,current) {
    if (sameProcessRecord(expected,current)) return 'match';
    const start = relateProcessStart(expected,current);
    if (start === 'different') return 'mismatch';
    return start === 'same' && recordOf(current)?.commandHash !== unreadableCommand ? 'mismatch' : 'unavailable';
}

/** Whether an observation proves that the recorded process ended: nobody has its number, or a process
 * that began at another time has it.
 * @param {unknown} expected @param {{status:string,current:unknown}} observation */
export function recordedProcessEnded(expected,observation) {
    return observation.status === 'exited'
        || observation.status === 'mismatch' && (observation.current === null || relateProcessStart(expected,observation.current) === 'different');
}

/** `/proc/<pid>/stat`. An ended child that its parent did not collect yet has neither memory nor threads left.
 * @param {string} text @param {number} [pid] @returns {{startToken:string,ended:boolean}|null} */
export function parseLinuxProcessStat(text,pid) {
    const close = text.lastIndexOf(')');
    if (close < 0 || pid !== undefined && Number(text.slice(0,text.indexOf(' '))) !== pid) return null;
    const fields = text.slice(close+1).trim().split(/\s+/);
    if (!/^\d+$/.test(fields[19] ?? '')) return null;
    // The first thread can end before the others. The process lives on then, although it is listed as Z.
    return {startToken:`linux:${fields[19]}`,ended:(fields[0] === 'Z' || fields[0] === 'X') && !(Number(fields[17]) > 1)};
}

/** What macOS is asked, in a fixed wording. */
export const fixedPsEnvironment = Object.freeze({LC_ALL:'C',TZ:'UTC'});
/** For a command line that is compared with a path. In the language `C`, which a program started from the desktop has, `ps` replaces
 * every letter outside of English. @param {string} platform @returns {Record<string,string>} */
export const readablePsEnvironment = platform => ({LC_ALL:platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'});
/** @param {number} pid */
export const fixedPsArguments = pid => ['-p',String(pid),'-o','lstart=','-o','command=','-ww'];
/** @param {string|null|undefined} output @param {(text:string)=>string} hash */
export function parseFixedPsFacts(output,hash) {
    const text = output?.trim(), parts = text ? /^(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(\S[^]*)$/.exec(text) : null;
    return text && parts ? {startToken:`utc:${parts[1]}`,commandHash:hash(parts[2]),stable:hash(text)} : null;
}

/** The script of both Windows readers. A normal user may not ask a service or an elevated program for its
 * start or command. Windows still lists when it was made, to the microsecond.
 * @param {unknown} output @returns {{startToken:string,commandLine:string|null}|null} */
export function parseWindowsProcessFacts(output) {
    const facts = recordOf(output);
    if (!facts) return null;
    /** @param {string} name @returns {string} */
    const text = name => { const value = /** @type {Record<string,unknown>} */ (facts)[name]; return typeof value === 'string' ? value.trim() : ''; };
    if (text('listed')) return {startToken:`windows:${text('listed')}`,commandLine:null};
    const command = /** @type {Record<string,unknown>} */ (facts).commandLine;
    return text('startToken') && typeof command === 'string' && command ? {startToken:`windows:${text('startToken')}`,commandLine:command} : null;
}

/** How long one question about a process may take. PowerShell alone needs several seconds on a slow or busy computer.
 * No answer in that time means "unknown".
 * @param {string} platform */
export const processAnswerMs = platform => platform === 'win32' ? 20_000 : 5000;

/** The first statement of every PowerShell that answers a question about processes. Without it the first command makes
 * PowerShell read all installed modules, which takes 20 to 30 seconds for a user whose list of them is not stored yet. */
export const windowsSystemModulesOnly = "$env:PSModulePath = [Environment]::SystemDirectory + '\\WindowsPowerShell\\v1.0\\Modules'";

/** The answer of `kill(pid,0)`. No permission means that a process with this number runs.
 * @param {string|undefined} code of the error, or undefined without one @returns {'alive'|'exited'|'unknown'} */
export function livenessOfSignal(code) {
    return code === undefined || code === 'EPERM' ? 'alive' : code === 'ESRCH' ? 'exited' : 'unknown';
}
