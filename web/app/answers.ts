import type { Blocked } from "../../src/account/domain/index.js";
import type { Remaining } from "../accounts/parts/usage";
import type { Runtime } from "../accounts/words";
import type { NoticeKind, NoticeState } from "../inbox/parts/notice";
import type { TalkFolder } from "../sessions/talks";
import type { TaskRow } from "../tasks/words";
import type { ServerEvent } from "./contract";
import type { Options, Project } from "./store";

export interface Account { id: string; runtime: Runtime; alias: string; places: string[]; blocked?: Blocked }
/** `blocked`: why its connected account cannot start a session in this profile now, although it may in another one. */
export interface Profile { name: string; accounts: string[]; separate: boolean; connected: Runtime[]; blocked?: Partial<Record<Runtime,Blocked>> }
export interface Login { runtime: Runtime; source: string; stable: boolean; email?: string; account?: string; connected: boolean }
/** One account at its provider, with every place that holds a login of it. */
export interface RealAccount { key: string; runtime: Runtime; email?: string; account?: string; places: string[]; identified: boolean; usage?: Remaining }
export interface Notice {
    id: string; kind: NoticeKind; state: NoticeState; project?: string; session?: string; title: string; text?: string;
    choices?: {id: string; label: string}[]; reply?: boolean; feature: string; checkout?: string; about?: {automation?: string; run?: string}; at: number; revision: number; read: boolean;
    answerable: boolean; attention: boolean;
}
/** Where a session runs. Without a profile the user has not picked one. */
export interface Place { environment: string; profile?: string }

/** What the server answers to requests that more than one screen makes. `App.request` finds the type by the name of the request, so no
 *  screen describes such an answer itself: `guard-answers.test.ts`. `web-answers.test.ts` compares them with what the server makes. */
export interface Answers {
    accountList: {real: RealAccount[]; accounts: Account[]; logins: Login[]; profiles: Profile[]};
    /** `unplaced`: conversations whose folder nobody knows. */
    conversationFolders: {folders: TalkFolder[]; unplaced: number; incomplete: boolean};
    environmentList: {
        environments: {id: string; title: string; source: string; prepares: boolean}[]; profiles: string[];
        standard: Place; project: Place | null; effective: Required<Place>;
    };
    /** `gap`: events were missed. */
    eventList: {events: ServerEvent[]; sequence: number; gap: boolean};
    inboxList: {notices: Notice[]; attention: number};
    pageOptions: Options;
    projectList: {projects: Project[]};
    taskList: {tasks: TaskRow[]; unread?: string[]};
}
/** Sends one request. The type of an answer that is not listed is what the caller expects. */
export interface Requests {
    <A extends keyof Answers>(action: A, params?: object, signal?: AbortSignal): Promise<Answers[A]>;
    <T = unknown>(action: string, params?: object, signal?: AbortSignal): Promise<T>;
}
