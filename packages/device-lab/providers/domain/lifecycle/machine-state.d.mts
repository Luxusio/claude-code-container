/** What a tool says about a machine now. `unknown`: it could not be asked, which is none of the others. */
export type MachineState = "running" | "stopped" | "absent" | "unknown";
export type MachineOperation = "start" | "stop" | "delete";
export function reached(operation: MachineOperation, commandSucceeded: boolean, look: () => MachineState): boolean;
export function reachedAsync(operation: MachineOperation, commandSucceeded: boolean, look: () => MachineState | Promise<MachineState>): Promise<boolean>;
export function tartListArguments(): string[];
export function tartMachineState(listed: string | null, instance: string): MachineState;
export function simulatorMachineState(state: unknown): MachineState;
export function sandboxMachineState(ids: readonly string[] | null, sandboxId: string): MachineState;
export function addressWasFound(device: unknown): boolean;
export function withoutFoundAddress<Device>(device: Device): Device;

export function endedRecording<Recording extends {active?: unknown}>(recording: Recording | null | undefined, endedAt: string): Recording | null;
