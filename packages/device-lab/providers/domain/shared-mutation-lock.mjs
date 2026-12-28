/** @typedef {{pid:number,startToken:string,commandHash:string,stable?:string}} LockProcessIdentity */
/** @typedef {{token:string,pid:number,host:string,bootId?:string,createdAt?:string,machine?:string,processIdentityStatus?:'recorded'|'unavailable',processIdentity?:LockProcessIdentity}} MutationLockRecord */
/** @param {unknown} value */
export function validMutationLockToken(value) { return typeof value === 'string' && /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(value); }
/** @param {unknown} value @param {number} pid @returns {LockProcessIdentity|null} */
function admittedIdentity(value,pid) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !('pid' in value) || value.pid !== pid || !('startToken' in value) || typeof value.startToken !== 'string'
        || value.startToken.length < 1 || value.startToken.length > 512
        || !('commandHash' in value) || typeof value.commandHash !== 'string' || !/^[a-f0-9]{64}$/i.test(value.commandHash)) return null;
    const stable = 'stable' in value && typeof value.stable === 'string' && /^[a-f0-9]{64}$/.test(value.stable) ? value.stable : undefined;
    return {pid,startToken:value.startToken,commandHash:value.commandHash,...(stable ? {stable} : {})};
}
/** @param {unknown} value @returns {MutationLockRecord|null} */
export function admitMutationLock(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !('token' in value) || typeof value.token !== 'string' || !validMutationLockToken(value.token)
        || !('pid' in value) || typeof value.pid !== 'number' || !Number.isInteger(value.pid) || value.pid <= 0
        || !('host' in value) || typeof value.host !== 'string' || value.host.length < 1 || value.host.length > 255) return null;
    const machine = 'machine' in value && typeof value.machine === 'string' && value.machine.length <= 128 ? value.machine : undefined;
    const bootId = 'bootId' in value ? value.bootId : undefined;
    const createdAt = 'createdAt' in value ? value.createdAt : undefined;
    const status = 'processIdentityStatus' in value ? value.processIdentityStatus : undefined;
    const rawIdentity = 'processIdentity' in value ? value.processIdentity : undefined;
    if (bootId !== undefined && (typeof bootId !== 'string' || bootId.length > 512)
        || createdAt !== undefined && (typeof createdAt !== 'string' || createdAt.length > 64)
        || status !== undefined && status !== 'recorded' && status !== 'unavailable') return null;
    const identity = rawIdentity === undefined ? null : admittedIdentity(rawIdentity,value.pid);
    if (rawIdentity !== undefined && !identity || status === 'recorded' && !identity || identity && status === 'unavailable') return null;
    return {token:value.token,pid:value.pid,host:value.host,...(machine ? {machine} : {}),
        ...(typeof bootId === 'string' ? {bootId} : {}),...(typeof createdAt === 'string' ? {createdAt} : {}),
        ...(status === 'recorded' || status === 'unavailable' ? {processIdentityStatus:status} : {}),...(identity ? {processIdentity:identity} : {})};
}
/** Only native Linux boot UUIDs provide independent evidence of reboot.
 * Clock-derived estimates and unknown/legacy identities require process evidence.
 * @param {unknown} left @param {unknown} right */
export function mutationBootProvesReboot(left,right) {
    const authoritative = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    return typeof left === 'string' && typeof right === 'string'
        && authoritative.test(left) && authoritative.test(right)
        && left.toLowerCase() !== right.toLowerCase();
}
/** Whether the number of the holder can be looked up here. A computer may be renamed while it runs, a Mac even by its network.
 * But copies of one installation have the same ID too, so another name needs the same start of the system as well.
 * @param {MutationLockRecord} lock @param {string} host @param {string|null} machine @param {string} boot */
export function mutationLockIsLocal(lock,host,machine,boot) {
    if (lock.machine && machine && lock.machine !== machine) return false;
    return lock.host === host || Boolean(lock.machine && machine && sameSystemStart(lock.bootId,boot));
}
/** Without a boot ID of the system it is told by its time, which a changed clock moves a little.
 * @param {string|undefined} left @param {string} right */
function sameSystemStart(left,right) {
    if (!left) return false;
    if (left === right) return true;
    const one = /:(\d+)$/.exec(left), other = /:(\d+)$/.exec(right);
    return !!one && !!other && Math.abs(Number(one[1])-Number(other[1])) <= 5;
}
/** What the user can do about a lock that nobody here can prove to be left over. Nothing to do about one whose holder runs.
 * @param {string} file @param {{kind:'value',value:MutationLockRecord}|{kind:'missing'|'malformed'|'unavailable'}} observed @param {boolean} local */
export function mutationLockRemedy(file,observed,local) {
    if (observed.kind === 'unavailable') return `You cannot read who holds the lock. If no CCC program runs, also none of another user, delete ${file} and try again.`;
    if (observed.kind !== 'value') return undefined;
    const {pid,host,processIdentity} = observed.value;
    if (!local) return `Process ${pid} of the computer or container "${host}" holds the lock, and only there can be seen whether it still runs. If no CCC program runs there, delete ${file} and try again.`;
    return processIdentity ? undefined : `Process ${pid} holds the lock. If that is no CCC program, delete ${file} and try again.`;
}
