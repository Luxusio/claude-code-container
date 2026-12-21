import type { ContainerIdentity } from "./container-identity.js";
import { createLabStateOwnershipPreparation } from "./container/application/lab-state-ownership.js";
import { createNativeLabStateOwnershipPorts } from "./container/adapters/lab-state-ownership.js";

/** Caller holds the shared startup lock; only this exact named volume is mounted. */
export function prepareLabStateOwnership(volume: string, imageId: string, identity: ContainerIdentity, previousImage?: string): void {
    createLabStateOwnershipPreparation(createNativeLabStateOwnershipPorts()).run(volume, imageId, identity, previousImage);
}
