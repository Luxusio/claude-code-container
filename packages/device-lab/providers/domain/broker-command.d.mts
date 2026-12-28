export interface ObservedCommand { commandLine?: string | null; arguments?: readonly string[] | null }
export function isBrokerServeCommand(observed: ObservedCommand, port: number, expectedCliPath: string | readonly string[] | null | undefined, ownNode?: string): boolean;
