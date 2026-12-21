export interface ClipboardChangePorts {
    readMarker(): Promise<string | null>;
    schedule(ms: number, action: () => void): () => void;
}
