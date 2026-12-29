import { isSeparate } from "../../account/adapters/profile-settings.js";
import { runtimeFacts } from "../../agent/domain/index.js";
import { isProvider } from "../../agent/domain/session.js";
import type { OwnerReplies } from "../../terminal/adapters/owner-client.js";
import type { Hold } from "../../terminal/application/hold.js";
import type { RestoredSessions } from "../adapters/closed.js";
import { ServerError } from "../adapters/errors.js";
import type { AccountService } from "../presentation/services.js";
import type { StartSession } from "./sessions.js";
import { aboutOf } from "./session-title.js";

type Listed = OwnerReplies["start"];
interface Ports {
    /** Read when a session starts, because features are created later. */
    accounts?(): AccountService | undefined;
    restored?: Pick<RestoredSessions,"continued">;
}
/** `id` is empty if the CLI names no conversation and opens its last one. `about`: what the title of the earlier session said. */
export interface Resumed { id: string; about?: string }

/** Its CLI tells which conversation it shows. */
export const reports = (runtime: string) => isProvider(runtime) && runtimeFacts[runtime].reportsConversation;
export const forks = (runtime: string) => isProvider(runtime) && runtimeFacts[runtime].forks;
const mayRun = ({state}: Pick<Listed,"state">) => state === "running" || state === "unknown";

/** Which conversation a session had, and whether a new one can open it now. */
export function conversations({accounts,restored}: Ports) {
    /** Conversations that starts have taken and no list shows yet. */
    const opening = new Set<{request: string; conversation: string}>();
    const of = (sessions: {id: string}[]) => accounts?.()?.conversationsOf?.(sessions.map(s => s.id)) ?? new Map<string,string>();
    /** Two CLIs would write to it. The same request may repeat a start that nobody confirmed. */
    function reserve(hold: Hold, request: string, conversation: string) {
        const entry = {request,conversation}, release = () => { opening.delete(entry); };
        opening.add(entry);
        hold.take({opened:release,never:release});
    }
    const isOpening = (conversation: string, request: string) => [...opening].some(o => o.conversation === conversation && o.request !== request);

    const openDetails = (active: Listed | undefined) => active ? {project:active.project,session:active.id} : undefined;
    /** The one that the CLI of the earlier session reported. */
    function takeReported(earlier: Listed, all: Listed[], known: Map<string,string>, request: string, hold: Hold) {
        const id = known.get(earlier.id)!;
        if (mayRun(earlier)) throw new ServerError("conversation-open","This conversation is still open in a running session.",openDetails(earlier));
        keepFrom(id,all,known,request,hold);
    }
    /** Nobody else can open it until this start is decided. */
    function keepFrom(id: string, all: Listed[], known: Map<string,string>, request: string, hold: Hold) {
        const active = all.find(s => s.state === "running" && known.get(s.id) === id) ?? all.find(s => mayRun(s) && known.get(s.id) === id);
        if (isOpening(id,request) || active) throw new ServerError("conversation-open","This conversation is still open in a running session.",openDetails(active));
        reserve(hold,request,id);
        const lost = all.filter(s => s.state === "lost" && known.get(s.id) === id);
        hold.take({opened:() => { restored?.continued(lost,Date.now()); }});
    }
    /** The last one can be that of any session that shares its files. Profiles without settings of their own share those of the home folder. */
    function takeLast(earlier: Listed, all: Listed[], request: string, hold: Hold) {
        if (mayRun(earlier)) throw new ServerError("conversation-open","This conversation is still open in a running session.",openDetails(earlier));
        const {runtime,environment,profile} = earlier.refs;
        const filesOf = (at: string, name?: string) => at === "docker" && isSeparate(name) ? name : "home", files = filesOf(environment,profile);
        const shares = ({refs}: Listed) => refs.runtime === runtime && filesOf(refs.environment,refs.profile) === files;
        const last = ["last",earlier.project,runtime,files].join(" ");
        const active = all.find(s => s.state === "running" && shares(s)) ?? all.find(s => mayRun(s) && shares(s));
        if (isOpening(last,request) || active)
            throw new ServerError("conversation-open","Another running session could have the last conversation open.",openDetails(active));
        reserve(hold,request,last);
    }
    return {
        of,
        /** Keeps a conversation, named by its ID, for one start. */
        keep:(id: string, all: Listed[], request: string, hold: Hold) => keepFrom(id,all,of(all),request,hold),
        /** The conversation that this request continues or copies. Other choices than the earlier session had would open it elsewhere, or not at all.
         *  One to continue is kept from other requests. */
        take(request: StartSession, checkout: string, profile: string, all: Listed[], hold: Hold): Resumed {
            const {requestId,resumeOf,forkOf} = request, earlier = all.find(s => s.id === (forkOf ?? resumeOf));
            if (!earlier) throw new ServerError("conversation-unknown","This session is no longer listed, so CCC cannot tell which conversation it had.");
            const {refs} = earlier;
            const isSamePlace = refs.runtime === request.runtime && refs.environment === request.environment && refs.profile === profile
                && refs.cwdRef === checkout && refs.folder === request.folder;
            if (!isSamePlace) throw new ServerError("unsupported","A conversation continues only with the CLI, profile, environment and folder it had.");
            const known = of(all), id = known.get(earlier.id), about = aboutOf(earlier.title);
            if (id === undefined && (forkOf || reports(refs.runtime)))
                throw new ServerError("conversation-unknown","The CLI of this session never reported a conversation.");
            // Nobody writes to the original, so it may be open.
            if (forkOf) return {id:id!,about};
            if (id === undefined) takeLast(earlier,all,requestId,hold);
            else takeReported(earlier,all,known,requestId,hold);
            return {id:id ?? "",about};
        },
    };
}
export type Conversations = ReturnType<typeof conversations>;
