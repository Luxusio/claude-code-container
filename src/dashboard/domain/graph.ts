export interface GraphSession {
    id: string;
    project: string;
    title: string;
    runtime: string;
    state: "running" | "exited" | "lost" | "unknown";
    phase?: string;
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
export interface Edge { kind: EdgeKind; from: string; to: string }
export interface Graph { sessions: Omit<GraphSession, "parent" | "peers" | "checkouts">[]; checkouts: GraphCheckout[]; edges: Edge[] }

/** One node per session and per checkout ID. Names and paths never decide what belongs together. */
export function buildGraph(sessions: GraphSession[], checkouts: GraphCheckout[]): Graph {
    const unique = [...new Map(sessions.map(s => [s.id,s])).values()], ids = new Set(unique.map(s => s.id));
    const folders = new Map(checkouts.map(c => [c.id,c])), used = new Set<string>(), talks = new Set<string>(), edges: Edge[] = [];
    for (const s of unique) {
        if (s.parent && s.parent !== s.id && ids.has(s.parent)) edges.push({kind:"created",from:s.parent,to:s.id});
        for (const peer of s.peers) {
            const [from,to] = [s.id,peer].sort();
            if (from === to || !ids.has(peer) || talks.has(from + to)) continue;
            talks.add(from + to);
            edges.push({kind:"talks",from,to});
        }
        for (const checkout of new Set(s.checkouts)) {
            // A disconnected folder is still what this session uses.
            if (!folders.has(checkout)) folders.set(checkout,{id:checkout,project:s.project,name:"연결을 끊은 폴더",path:""});
            used.add(checkout);
            edges.push({kind:"uses",from:s.id,to:checkout});
        }
    }
    return {sessions:unique.map(({parent:_parent,peers:_peers,checkouts:_checkouts,...s}) => s),checkouts:[...folders.values()].filter(c => used.has(c.id)),edges};
}
