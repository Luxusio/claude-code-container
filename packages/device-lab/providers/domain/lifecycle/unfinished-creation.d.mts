export interface CreationNote {
    deviceId: string;
    made: {
        /** Of the AVD, simulator or VM. */
        name: string;
        /** Nothing had this name before, so what has it now was made by this creation. */
        nameWasFree: boolean;
        /** The folder of the AVD. */
        root?: string;
        /** Simulators with the same name that were there before. */
        before?: string[];
    };
}
export function creationNote(value: unknown): CreationNote | null;
export function creationIsRecorded(note: CreationNote, records: readonly unknown[]): boolean;
export function simulatorOfCreation(note: CreationNote, simulators: readonly { name?: unknown; udid?: unknown; state?: unknown }[], records: readonly unknown[]):
    { kind: "absent" } | { kind: "made"; udid: string } | { kind: "unknown" };
