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

import { describe, expect, it } from 'vitest';
import { inventoryLayout, interfaceSortKey } from './inventory.ts';

describe('inventoryLayout', () => {
  it('gives only switch drivers the switch layout, and a missing driver the server one', () => {
    expect(inventoryLayout('cisco_nxos').interfaces).toBe('switch');
    for (const driver of ['idrac', 'redfish', null, undefined]) {
      expect(inventoryLayout(driver).interfaces).toBe('host');
    }
  });
});

describe('interfaceSortKey', () => {
  it('orders port numbers by value', () => {
    const names = ['Ethernet1/10', 'Ethernet1/2', 'Ethernet1/1', 'mgmt0', 'Ethernet1/54'];
    expect([...names].sort((a, b) => interfaceSortKey(a).localeCompare(interfaceSortKey(b)))).toEqual([
      'Ethernet1/1',
      'Ethernet1/2',
      'Ethernet1/10',
      'Ethernet1/54',
      'mgmt0',
    ]);
  });
});
