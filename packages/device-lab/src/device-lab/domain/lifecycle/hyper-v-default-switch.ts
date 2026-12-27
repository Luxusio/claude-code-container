/**
 * The switch that Hyper-V makes by itself, and whose DHCP a new Linux guest uses until it has its own address.
 * Windows translates its name, but its id is the same on every computer.
 */
export const HYPER_V_DEFAULT_SWITCH_ID = "c08cb7b8-9b3c-408e-8e30-5e16a3aeb444";
/** Its English name. Also accepted for a switch that somebody made in its place where Windows makes none, as on a server. */
export const HYPER_V_DEFAULT_SWITCH_NAME = "Default Switch";

/** Whether an adapter is connected to that switch. */
export const isOnHyperVDefaultSwitch = ({switchId, switchName}: {readonly switchId: string | null; readonly switchName: string | null}): boolean =>
    switchId?.toLowerCase() === HYPER_V_DEFAULT_SWITCH_ID || switchName === HYPER_V_DEFAULT_SWITCH_NAME;
