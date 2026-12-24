import { Agent } from "node:http";

/** For requests to a program on this computer: one connection for each, and this side closes it once it has the whole answer.
 *  With `agent: false` the other side closes as soon as it has answered. On Windows the answer is then often lost with an ECONNRESET, in more than
 *  half of the requests on one computer. On macOS that can happen before the last part of a long request counts as written here (EPIPE). */
export const closingAgent = new Agent({keepAlive:true});
// Never used again: the other program may have ended in the meantime. Node takes a limit of 0 free connections for no limit.
closingAgent.keepSocketAlive = () => false;
