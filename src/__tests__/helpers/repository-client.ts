import { createEvents } from "../../server/application/events.js";
import { nativeOperations } from "../../server/composition/operations.js";
import type { Sessions } from "../../server/composition/sessions.js";
import { nativeProjects } from "../../project/composition/native.js";
import { nativeRepositories } from "../../repository/presentation/feature.js";

const idle: Pick<Sessions,"isStarting" | "startingIn" | "vacate"> = {isStarting:() => false,startingIn:() => 0,vacate:(_path,work) => work()};
/** The real feature with real Git and files. Only the list of sessions is a stand-in, unless `real` brings its own. */
export function client(open: {checkouts: string[]; state: string}[] = [], outside = {count:0}, real?: Sessions) {
    const projects = nativeProjects(), events = createEvents(Date.now,error => { throw error; });
    const sessions = real ?? {...idle,list:async () => ({sessions:open.map(s => ({state:s.state,refs:{checkouts:s.checkouts}}))})} as unknown as Sessions;
    return {projects,events,repositories:nativeRepositories({projects,sessions,events,operations:nativeOperations()},async () => outside.count)};
}
// As a program: one request in its own process, as another CCC process would do it.
if (process.argv[2]) {
    const [method,input] = JSON.parse(process.argv[2]) as ["prepare" | "add",never];
    client().repositories[method](input).then(value => console.log(JSON.stringify({value})),error => console.log(JSON.stringify({code:error.code,message:error.message})));
}
