import { createHmac, scrypt, timingSafeEqual } from "node:crypto";

export interface Ends { guest: string; host: string }
/** Slow on purpose: whoever stands between both ends and sees one proof still cannot find the code while it counts. The guest has a new key for each
 *  connection, so nobody can prepare for it. */
export const slowKey = (code: string, {guest,host}: Ends) => new Promise<Buffer>((done,fail) => {
    scrypt(code,["ccc computer",guest,host].join(" "),32,{N:32768,r:8,p:1,maxmem:64 * 1024 * 1024},(error,key) => { if (error) fail(error); else done(key); });
});
/** Says that this side knows the code, for these two keys only. So nobody in between can pass it on with a key of their own. */
export const proofOf = (side: "guest" | "host", key: Buffer, {guest,host}: Ends) => createHmac("sha256",key).update([side,guest,host].join(" ")).digest("hex");
export function isProof(given: string, wanted: string) {
    const [one,other] = [given,wanted].map(text => Buffer.from(text));
    return one.length === other.length && timingSafeEqual(one,other);
}
