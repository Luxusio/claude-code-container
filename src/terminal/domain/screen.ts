export interface TerminalSize { cols: number; rows: number }

/** `above`: rows that have left the screen at the top and can be scrolled back to. */
export interface Picture extends TerminalSize { output: string; above: number }
/** A terminal without a display. It keeps what the output looks like instead of the output. All calls take effect in their order. */
export interface Screen {
    write(output: string): void;
    resize(size: TerminalSize): void;
    /** Output that gives an empty terminal of that size the same picture, modes and cursor as at the time of this call. */
    picture(): Promise<Picture>;
    /** Everything that was written until now has taken effect. */
    settled(): Promise<void>;
    dispose(): void;
}
