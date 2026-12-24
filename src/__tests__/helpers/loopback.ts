import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "vitest";

const policy = "default-src 'none'";
/** Some programs, such as ad blockers, change pages on their way, also those of 127.0.0.1. Then nobody can check here what the server
 *  itself has sent. Asks with a server of its own, so a wrong header of CCC is never taken for such a change. */
export async function pagesArriveOrSkip(context: Pick<TestContext, "skip">) {
    const plain = createServer((_req,res) => { res.writeHead(200,{"Content-Type":"text/html","Content-Security-Policy":policy}); res.end("<!doctype html><html><head></head><body></body></html>"); });
    await new Promise<void>(done => { plain.listen(0,"127.0.0.1",done); });
    try {
        const answer = await fetch("http://127.0.0.1:" + (plain.address() as AddressInfo).port);
        await answer.text();
        if (answer.headers.get("content-security-policy") !== policy) context.skip("Another program on this computer changes the pages of 127.0.0.1");
    } finally { plain.close(); }
}
