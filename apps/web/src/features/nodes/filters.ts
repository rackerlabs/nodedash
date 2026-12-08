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

import type { NodeRow } from '@nodedash/shared';

export type MaintenanceFilter = 'all' | 'only' | 'exclude';

export interface NodeFilters {
  search: string;
  provisionStates: string[];
  resourceClasses: string[];
  maintenance: MaintenanceFilter;
}

export const EMPTY_FILTERS: NodeFilters = {
  search: '',
  provisionStates: [],
  resourceClasses: [],
  maintenance: 'all',
};

/**
 * Free-text search spans every column an operator is likely to paste in: node
 * name, node uuid, instance uuid, instance name, lessee and the maintenance reason.
 */
function matchesSearch(row: NodeRow, needle: string): boolean {
  if (!needle) return true;
  const haystacks = [
    row.name,
    row.uuid,
    row.instanceUuid,
    row.instanceName,
    row.lessee,
    row.provisionState,
    row.maintenanceReason,
  ];
  return haystacks.some((value) => value?.toLowerCase().includes(needle));
}

/** Key a node's provision state is counted and filtered under, so a null state is selectable. */
export function provisionStateKey(row: NodeRow): string {
  return row.provisionState ?? 'unknown';
}

/** Nodes without a resource class are grouped under the empty string, labelled in the menu. */
export const NO_RESOURCE_CLASS = '';

export function resourceClassKey(row: NodeRow): string {
  return row.resourceClass || NO_RESOURCE_CLASS;
}

export function applyNodeFilters(rows: readonly NodeRow[], filters: NodeFilters): NodeRow[] {
  const needle = filters.search.trim().toLowerCase();
  const states = new Set(filters.provisionStates);
  const classes = new Set(filters.resourceClasses);
  return rows.filter((row) => {
    if (!matchesSearch(row, needle)) return false;
    if (states.size > 0 && !states.has(provisionStateKey(row))) return false;
    if (classes.size > 0 && !classes.has(resourceClassKey(row))) return false;
    if (filters.maintenance === 'only' && !row.maintenance) return false;
    if (filters.maintenance === 'exclude' && row.maintenance) return false;
    return true;
  });
}

export function countActiveFilters(filters: NodeFilters): number {
  let count = 0;
  if (filters.search.trim()) count += 1;
  if (filters.provisionStates.length > 0) count += 1;
  if (filters.resourceClasses.length > 0) count += 1;
  if (filters.maintenance !== 'all') count += 1;
  return count;
}

function countBy(
  rows: readonly NodeRow[],
  key: (row: NodeRow) => string,
): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = key(row);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Provision states actually present in the fleet, with counts, for the filter menu. */
export function provisionStateCounts(rows: readonly NodeRow[]): Array<{ state: string; count: number }> {
  return countBy(rows, provisionStateKey).map(({ value, count }) => ({ state: value, count }));
}

/** Resource classes actually present in the fleet, with counts, for the filter menu. */
export function resourceClassCounts(
  rows: readonly NodeRow[],
): Array<{ resourceClass: string; count: number }> {
  return countBy(rows, resourceClassKey).map(({ value, count }) => ({ resourceClass: value, count }));
}
