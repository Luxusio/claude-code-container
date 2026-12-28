import type {BrokerIosLifecycleRequest, BrokerIosProviderResult, BrokerIosCreateResult, BrokerIosPlannedCommand, BrokerIosClaim, BrokerIosPublication, BrokerIosPublicationChange, BrokerIosAuxiliaryFacts, BrokerIosShutdownObservation, BrokerIosConditionalShutdownExecution} from "../../domain/lifecycle/ios-simulator-lifecycle.js";
export type BrokerIosOwnedTarget = {ok: true; target: string; state?: string | null} | {ok: false; error: string; missing: string[]; absent?: boolean};
export interface BrokerIosAuxiliaryCleanup {result: BrokerIosAuxiliaryFacts; device: unknown; committed: boolean;}
/** One prepared native effect at a time; eligibility, publication and recovery stay inward. */
export interface BrokerIosSimulatorLifecyclePorts<Effect> {
    readonly execute: (effect: Effect, options: {timeoutMs: number; outputLimit: number}) => BrokerIosProviderResult | PromiseLike<BrokerIosProviderResult>;
    readonly executeCreate: (effect: Effect, options: {timeoutMs: number; outputLimit: number}) => BrokerIosCreateResult | PromiseLike<BrokerIosCreateResult>;
    readonly executeShutdownIfCurrent: (ownerId: string, parsed: BrokerIosLifecycleRequest, expected: unknown, effect: Effect, options: {remainingMs: () => number; outputLimit: number}) => BrokerIosConditionalShutdownExecution | PromiseLike<BrokerIosConditionalShutdownExecution>;
    readonly observeShutdown: (effect: Effect, ownerId: string, device: unknown, options: {timeoutMs: number; outputLimit: number}) => BrokerIosShutdownObservation | PromiseLike<BrokerIosShutdownObservation>;
    /** Waits until the simulator that `effect` starts can be used; not ready when the time runs out first. */
    readonly confirmBoot: (effect: Effect, options: {timeoutMs: number; outputLimit: number}) => PromiseLike<{ready: boolean}>;
    /** As `simctl list` names it; null when it could not be read. */
    readonly observeState: (effect: Effect, ownerId: string, device: unknown, options: {timeoutMs: number; outputLimit: number}) => string | null | PromiseLike<string | null>;
    readonly prepareCreate: (input: {simulatorName: string; ownerPrefix: string; deviceType: unknown; runtime: unknown}) => BrokerIosPlannedCommand<Effect>;
    readonly prepareExisting: (input: {parsed: BrokerIosLifecycleRequest; target: string}) => BrokerIosPlannedCommand<Effect>;
    readonly prepareDelete: (effect: Effect, target: string) => Effect;
    readonly timestamp: () => string;
    readonly claimDefinition: (ownerId: string, parsed: BrokerIosLifecycleRequest, device: Record<string,unknown>) => BrokerIosClaim;
    readonly cleanupAuxiliary: (ownerId: string, parsed: BrokerIosLifecycleRequest, expected: unknown) => BrokerIosAuxiliaryCleanup;
    readonly publish: (ownerId: string, stateKey: string, deviceId: string, expected: unknown, change: BrokerIosPublicationChange, options?: {remainingMs: () => number}) => BrokerIosPublication;
    readonly stateErrorCode: (error: unknown) => string | null;
    /** For a command that only looks. */
    readonly commandTimeoutMs: number;
    /** For a command that makes, turns off, resizes or deletes the machine. */
    readonly machineTimeoutMs: number;
    readonly outputLimit: number;
    readonly now: () => number;
    readonly sleep: (milliseconds: number) => Promise<void>;
    readonly verifyOwnedTarget: (ownerId: string, device: unknown) => BrokerIosOwnedTarget | PromiseLike<BrokerIosOwnedTarget>;
}
