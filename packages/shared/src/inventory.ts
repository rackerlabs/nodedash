/*
Copyright 2026 Rackspace Technology.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

/**
 * Drivers whose node is a network switch rather than a server. Their inspection reports
 * front-panel ports with the optic plugged into each, and the chassis parts, instead of
 * disks and PCI devices.
 */
export const SWITCH_DRIVERS: readonly string[] = ['cisco_nxos'];

/** Which inventory sections make sense for a node, decided by its driver. */
export interface InventoryLayout {
  /** `switch` shows each port's transceiver; `host` shows LLDP, speed and PXE. */
  interfaces: 'host' | 'switch';
  disks: boolean;
  pciDevices: boolean;
  components: boolean;
}

export function isSwitchDriver(driver: string | null | undefined): boolean {
  return !!driver && SWITCH_DRIVERS.includes(driver);
}

export function inventoryLayout(driver: string | null | undefined): InventoryLayout {
  if (isSwitchDriver(driver)) {
    return { interfaces: 'switch', disks: false, pciDevices: false, components: true };
  }
  return { interfaces: 'host', disks: true, pciDevices: true, components: false };
}

/**
 * Sorts names with their numbers by value, so `Ethernet1/10` comes after `Ethernet1/9`
 * rather than after `Ethernet1/1`.
 */
export function interfaceSortKey(name: string | null | undefined): string {
  return (name ?? '').replace(/\d+/g, (digits) => digits.padStart(8, '0'));
}
