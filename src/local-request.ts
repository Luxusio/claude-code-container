import { request, type IncomingMessage } from "node:http";
import { json, text } from "node:stream/consumers";
import { closingAgent } from "./closing-agent.js";

export interface LocalAnswer {
    ok: boolean;
    text(): Promise<string>;
    json(): Promise<unknown>;
    /** For an answer that goes on. */
    body: IncomingMessage;
}

/** Asks a CCC server on this computer. Not with `fetch`: if the server dies just when the connection opens, Node.js throws an error there that nobody can
 *  catch, and the whole process ends. This one follows no redirect and tells no proxy. After a time limit it throws the reason of `signal`. */
export const askLocal = (port: number, path: string, key: string, body: object, signal?: AbortSignal) => new Promise<LocalAnswer>((done,fail) => {
    const content = JSON.stringify(body);
    request({host:"127.0.0.1",port,path,method:"POST",agent:closingAgent,signal,
        headers:{Authorization:"Bearer " + key,"Content-Type":"application/json","Content-Length":Buffer.byteLength(content)}},answer => {
        const status = answer.statusCode ?? 0;
        done({ok:status >= 200 && status < 300,text:() => text(answer),json:() => json(answer),body:answer});
    }).on("error",error => { fail(signal?.aborted ? signal.reason as Error : error); }).end(content);
});
