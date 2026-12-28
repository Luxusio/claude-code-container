import { runtimes, type ShownSession } from "../sessions/parts/state";
import { holds } from "./search";
export * from "../sessions/parts/state";

/** A session is known by its name, by what the tree shows beside it, and by its id. */
export const found = (s: ShownSession, query: string) =>
    holds([s.title,s.label,runtimes[s.refs.runtime] ?? "플러그인",s.id].filter(Boolean).join(" "),query);
