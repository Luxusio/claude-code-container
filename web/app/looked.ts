import { family, homeId } from "../../src/project/domain/home.js";
import { sessionWords } from "../../src/agent/domain/index.js";
import { archived } from "./tree";
import type { Project, Session, Store } from "./store";

const kept = "ccc-looked";
/** Whether it gave an answer or broke down, and the user has not looked at it yet. What an agent started tells its result to that one. */
const isOver = (s: Session) => s.state === "running" && !archived(s) && s.origin !== "agent" && (s.activity?.state === "ready" || s.activity?.state === "failed");

/** What came to an end in a project while the user was elsewhere. Its page shows all of its conversations, so there nothing of it is news any more. */
export function createLooked(store: Pick<Store,"view" | "projects" | "sessions">) {
    /** By project: the last end that the user saw there. */
    let seen: Record<string,number> = {};
    try { seen = JSON.parse(localStorage.getItem(kept) ?? "{}"); } catch { /* no storage */ }
    const last = (project: string) => Math.max(0,...store.sessions(project).filter(isOver).map(s => s.activity!.since));
    return {
        look() {
            const view = store.view();
            if (document.hidden || !("project" in view) || view.session !== undefined) return;
            const all = store.projects(), news = family(homeId(view.project,all),all).map(id => [id,last(id)] as const).filter(([id,at]) => at > (seen[id] ?? 0));
            if (!news.length) return;
            // Another window may have written meanwhile. Projects that are gone need no place.
            try { seen = {...JSON.parse(localStorage.getItem(kept) ?? "{}"),...seen}; } catch { /* no storage */ }
            seen = Object.fromEntries(Object.entries({...seen,...Object.fromEntries(news)}).filter(([id]) => all.some(p => p.id === id)));
            try { localStorage.setItem(kept,JSON.stringify(seen)); } catch { /* no storage */ }
        },
        /** The mark for these projects, which stand together. */
        news(projects: readonly Project[]): "failed" | "ready" | undefined {
            const states = projects.flatMap(p => store.sessions(p.id).filter(s => isOver(s) && s.activity!.since > (seen[p.id] ?? 0)).map(s => sessionWords({state:s.state,activity:s.activity!.state}).mark));
            return states.includes("failed") ? "failed" : states.length ? "ready" : undefined;
        },
    };
}
