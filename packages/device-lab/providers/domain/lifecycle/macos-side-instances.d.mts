export interface MacosSideInstances {
    snapshots?: Array<{ id: string; provider?: string; providerInstance?: string }>;
    restoreRecovery?: { candidateProviderInstance?: string | null; supersededCandidateProviderInstances?: string[] } | null;
}
export function snapshotProviderInstances(device: MacosSideInstances): Array<{ kind: string; id?: string; instance: string }>;
export function restoreRecoveryProviderInstances(device: MacosSideInstances): Array<{ kind: string; id?: string; instance: string }>;
export function withoutProviderInstance<Device extends MacosSideInstances>(device: Device, instance: string): Pick<Device, "snapshots" | "restoreRecovery">;
