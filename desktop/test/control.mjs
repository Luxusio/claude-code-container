// What the tests on Windows share: waiting, and the debugger of the app and its page.
import { createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";

export async function until(what, look, limit = 30000) {
    for (const end = Date.now() + limit; Date.now() < end; await pause(100)) { const found = await look(); if (found) return found; }
    throw new Error("Not within " + limit / 1000 + " s: " + what);
}
export const freePort = () => new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
export async function debug(url) {
    const socket = new WebSocket(url), waiting = new Map();
    let last = 0;
    await new Promise((done,fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("no debugger")); });
    socket.onmessage = ({data}) => { const {id,result,error} = JSON.parse(data); waiting.get(id)?.(error ? {error} : {result}); };
    socket.onclose = () => { for (const done of waiting.values()) done({error:{message:"closed"}}); };
    const send = async (method,params = {}) => {
        const {result,error} = await new Promise(done => { setTimeout(done,20000,{error:{message:"no answer"}}).unref(); waiting.set(++last,done); socket.send(JSON.stringify({id:last,method,params})); });
        if (error) throw new Error(method + ": " + error.message);
        return result;
    };
    return {send,close:() => socket.close(),async run(expression) {
        const {result,exceptionDetails} = await send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
    }};
}
