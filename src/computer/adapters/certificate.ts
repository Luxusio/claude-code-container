import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/** What a computer proves itself with. `id`: the hash of its public key, by which others know it. */
export interface Identity { key: string; certificate: string; id: string }

const der = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts), {length} = body;
    const size = length < 128 ? [length] : length < 256 ? [0x81,length] : [0x82,length >> 8,length & 255];
    return Buffer.concat([Buffer.from([tag,...size]),body]);
};
const sequence = (...parts: Buffer[]) => der(0x30,...parts);
const ecdsaWithSha256 = sequence(Buffer.from("06082a8648ce3d040302","hex")), commonName = Buffer.from("0603550403","hex");
export const idOf = (key: KeyObject) => createHash("sha256").update(key.export({type:"spki",format:"der"})).digest("hex");

/** Node has no function for a certificate. TLS needs one to carry the key, and nobody reads anything else in it: it is signed by itself and does
 *  not end. P-256, because the TLS of the desktop app knows no Ed25519. */
export function newIdentity(): Identity {
    const {publicKey,privateKey} = generateKeyPairSync("ec",{namedCurve:"P-256"});
    const name = sequence(der(0x31,sequence(commonName,der(0x0c,Buffer.from("CCC")))));
    const serial = randomBytes(16);
    serial[0] = serial[0] & 0x7f | 0x40; // positive, in the shortest form
    const always = sequence(der(0x17,Buffer.from("000101000000Z")),der(0x18,Buffer.from("99991231235959Z")));
    const content = sequence(der(0xa0,der(2,Buffer.from([2]))),der(2,serial),ecdsaWithSha256,name,always,name,publicKey.export({type:"spki",format:"der"}));
    const signed = sequence(content,ecdsaWithSha256,der(3,Buffer.from([0]),sign("sha256",content,privateKey)));
    return {key:privateKey.export({type:"pkcs8",format:"pem"}) as string,id:idOf(publicKey),
        certificate:"-----BEGIN CERTIFICATE-----\n" + signed.toString("base64").replace(/.{64}(?=.)/g,"$&\n") + "\n-----END CERTIFICATE-----\n"};
}
export const identityOf = (key: string, certificate: string): Identity => ({key,certificate,id:idOf(createPublicKey(createPrivateKey(key)))});
