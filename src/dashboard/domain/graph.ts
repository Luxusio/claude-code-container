export interface GraphSession {
    id: string;
    project: string;
    title: string;
    runtime: string;
    state: "running" | "exited" | "lost" | "unknown";
    phase?: string;
    /** Delegated work. Only its phase says how it went. */
    job?: boolean;
    exitCode?: number;
    /** What the agent itself reported last. */
    activity?: {state: "working" | "waiting" | "ready" | "idle" | "failed"; since: number};
    /** Marked by the user. */
    completed: boolean;
    external: boolean;
    parent?: string;
    peers: string[];
    checkouts: string[];
    /** Only what the CLI itself reported. An absent list means that it reports nothing. */
    subagents?: {id: string; type: string; state: "running" | "ended"}[];
}
export interface GraphCheckout { id: string; project: string; name: string; path: string; repository?: string }
export type EdgeKind = "created" | "talks" | "uses";
/** `silent`: the two may send each other messages, but no message is known. */
export interface Edge { kind: EdgeKind; from: string; to: string; silent?: true }
/** A project whose sessions could not be read. Without a name: a folder that CCC made for a session without a project. */
export interface Unread { id: string; name?: string }
export interface Graph { sessions: Omit<GraphSession, "parent" | "peers" | "checkouts">[]; checkouts: GraphCheckout[]; edges: Edge[] }

/** What belongs to one session: whoever started it, whatever it started, and whoever it talks to, however many steps away.
 *  Working in the same folder relates nobody. */
export function around(graph: Graph, session: string): Graph {
    const near = new Map<string,string[]>(), found = new Set(graph.sessions.some(s => s.id === session) ? [session] : []);
    for (const {kind,from,to} of graph.edges) if (kind !== "uses") {
        near.set(from,[...near.get(from) ?? [],to]);
        near.set(to,[...near.get(to) ?? [],from]);
    }
    for (const id of found) for (const next of near.get(id) ?? []) found.add(next);
    const edges = graph.edges.filter(e => found.has(e.from)), used = new Set(edges.map(e => e.to));
    return {sessions:graph.sessions.filter(s => found.has(s.id)),checkouts:graph.checkouts.filter(c => used.has(c.id)),edges};
}

/** One node per session and per checkout ID. Names and paths never decide what belongs together. */
export function buildGraph(sessions: GraphSession[], checkouts: GraphCheckout[], exchanges: {from: string; to: string}[] = []): Graph {
    const unique = [...new Map(sessions.map(s => [s.id,s])).values()], ids = new Set(unique.map(s => s.id));
    const folders = new Map(checkouts.map(c => [c.id,c])), used = new Set<string>(), talks = new Set<string>(), edges: Edge[] = [];
    function talk(a: string, b: string, silent: boolean) {
        const [from,to] = [a,b].sort();
        if (from === to || !ids.has(from) || !ids.has(to) || talks.has(from + to)) return;
        talks.add(from + to);
        edges.push({kind:"talks",from,to,...(silent ? {silent} : {})});
    }
    // Also between a parent and its child, who need no link of the user.
    for (const {from,to} of exchanges) talk(from,to,false);
    for (const s of unique) {
        if (s.parent && s.parent !== s.id && ids.has(s.parent)) edges.push({kind:"created",from:s.parent,to:s.id});
        for (const peer of s.peers) talk(s.id,peer,true);
        for (const checkout of new Set(s.checkouts)) {
            // A disconnected folder is still what this session uses.
            if (!folders.has(checkout)) folders.set(checkout,{id:checkout,project:s.project,name:"연결을 끊은 폴더",path:""});
            used.add(checkout);
            edges.push({kind:"uses",from:s.id,to:checkout});
        }
    }
    return {sessions:unique.map(({parent:_parent,peers:_peers,checkouts:_checkouts,...s}) => s),checkouts:[...folders.values()].filter(c => used.has(c.id)),edges};
}
