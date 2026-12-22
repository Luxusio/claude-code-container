import { runtimeFacts } from "../../agent/domain/index.js";
import { isProvider } from "../../agent/domain/session.js";
import type { OwnerReplies } from "../../terminal/adapters/owner-client.js";
import type { Hold } from "../../terminal/application/hold.js";
import type { SessionReferences } from "../../terminal/domain/session.js";
import { ServerError } from "../adapters/errors.js";
import { sessionContainers } from "../adapters/session-containers.js";
import type { AccountService } from "../presentation/services.js";
import type { StartSession } from "./sessions.js";
import { aboutOf } from "./session-title.js";

type Listed = OwnerReplies["start"];
interface Ports {
    /** Read when a session starts, because features are created later. */
    accounts?(): AccountService | undefined;
    report?(error: unknown): void;
}
/** `id` is empty if the CLI names no conversation and opens its last one. `about`: what the title of the earlier session said. */
export interface Resumed { id: string; about?: string }

/** Its CLI tells which conversation it shows. */
export const reports = (runtime: string) => isProvider(runtime) && runtimeFacts[runtime].reportsConversation;
export const forks = (runtime: string) => isProvider(runtime) && runtimeFacts[runtime].forks;
/** Its conversations are deleted with the container. */
export const livesInContainer = ({runtime,environment}: Pick<SessionReferences,"runtime" | "environment">) =>
    environment === "docker" && isProvider(runtime) && !runtimeFacts[runtime].survivesContainer;
const mayRun = ({state}: Pick<Listed,"state">) => state === "running" || state === "unknown";

/** Which conversation a session had, and whether a new one can open it now. */
export function conversations({accounts,report}: Ports) {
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

    /** The one that the CLI of the earlier session reported. */
    function takeReported(earlier: Listed, all: Listed[], known: Map<string,string>, request: string, hold: Hold) {
        const id = known.get(earlier.id)!;
        const isOpen = isOpening(id,request) || all.some(s => mayRun(s) && (s.id === earlier.id || known.get(s.id) === id));
        if (isOpen) throw new ServerError("conversation-open","This conversation is still open in a running session.");
        reserve(hold,request,id);
    }
    /** The last one can be that of any session that shares its files. Those are kept per profile and account, not per folder. */
    function takeLast(earlier: Listed, all: Listed[], request: string, hold: Hold) {
        if (mayRun(earlier)) throw new ServerError("conversation-open","This conversation is still open in a running session.");
        const {runtime,environment,profile} = earlier.refs;
        const accountOf = (session: string) => accounts?.()?.accountOf(session)?.account, own = accountOf(earlier.id);
        const shares = ({id,refs}: Listed) => refs.runtime === runtime && refs.environment === environment && refs.profile === profile
            && (own === undefined || [own,undefined].includes(accountOf(id)));
        const last = ["last",earlier.project,runtime,environment,profile].join(" ");
        if (isOpening(last,request) || all.some(s => mayRun(s) && shares(s)))
            throw new ServerError("conversation-open","Another running session could have the last conversation open.");
        reserve(hold,request,last);
    }
    /** Undefined if nobody knows it, also because the records cannot be read. */
    function containerOf(session: string) {
        try { return sessionContainers.of(session); }
        catch (error) { return void report?.(error); }
    }
    return {
        of,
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
        /** Refuses a conversation that ended with its container, and one of which nobody knows that, unless the user agreed.
         *  The CLI would silently begin an empty one. */
        checkContainer({resumeOf,evenIfGone}: StartSession, container?: string) {
            if (resumeOf === undefined) return;
            const before = containerOf(resumeOf);
            const known = before !== undefined && container !== undefined;
            if (known && before !== container)
                throw new ServerError("conversation-gone","The container with this conversation was replaced. The conversation was deleted with it.");
            if (!known && !evenIfGone)
                throw new ServerError("conversation-unverified","CCC does not know whether the container with this conversation was replaced. The conversation may be deleted.");
        },
        rememberContainer(session: string, {cwdRef,profile}: SessionReferences, container?: string) {
            if (container === undefined) return;
            try { sessionContainers.remember(session,cwdRef + " " + profile,container); }
            catch (error) { report?.(error); }
        },
        /** Only decides about a button, so a list that cannot be read must not hide the sessions. */
        replacedContainers() {
            try { return sessionContainers.replaced(); }
            catch (error) { return void report?.(error); }
        },
    };
}
export type Conversations = ReturnType<typeof conversations>;
