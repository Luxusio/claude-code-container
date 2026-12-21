export interface SessionEvents {
    /** Return a disposer for this session only. */
    registerCleanup(cleanup: () => void | Promise<void>): () => void;
    ownershipLost(error: Error): void;
}
