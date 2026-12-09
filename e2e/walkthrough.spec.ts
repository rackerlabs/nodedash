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

import { expect, test, type Page } from '@playwright/test';

/**
 * End-to-end walkthrough against the mock backend: sign in, pick a project, find
 * a node, and drive each hardware action. This is the path a reviewer clicks, kept
 * honest by CI.
 */

/** infra/baremetal owns the Dell fleet, so it is the project most work happens in. */
const PROJECT = 'baremetal';

/** Counts are rendered with locale grouping, e.g. "2,250". */
function count(text: string): number {
  return Number(text.replace(/[^\d]/g, ''));
}

async function signIn(page: Page, scenario = 'default') {
  await page.goto(`/nodes?scenario=${scenario}`);
  await page.getByRole('button', { name: /Continue with Corp SSO/ }).click();
  await expect(page.getByRole('dialog', { name: 'Select a project' })).toBeVisible();
}

async function chooseProject(page: Page, name = PROJECT) {
  const dialog = page.getByRole('dialog', { name: 'Select a project' });
  await dialog.getByRole('combobox').fill(name);
  await dialog
    .getByRole('option', { name: new RegExp(`^${name}\\b`) })
    .first()
    .click();
  await expect(page.getByRole('button', { name: new RegExp(name) })).toBeVisible();
}

/** Opens the first node in the fleet table and returns its name. */
async function openFirstNode(page: Page): Promise<string> {
  const nodeLink = page.getByRole('row').getByRole('link').first();
  const label = (await nodeLink.innerText()).trim();
  await nodeLink.click();
  await expect(page.getByRole('link', { name: 'All nodes' })).toBeVisible();
  return label;
}

/** Opens the first node matching a fleet search and returns its name. */
async function openNodeMatching(page: Page, search: string): Promise<string> {
  await page.getByLabel('Search nodes').fill(search);
  const nodeLink = page.getByRole('row').getByRole('link').first();
  const label = (await nodeLink.innerText()).trim();
  await nodeLink.click();
  await expect(page.getByRole('link', { name: 'All nodes' })).toBeVisible();
  return label;
}

test.describe('regions', () => {
  test('asks for a region when there is more than one, and keeps the project across a switch', async ({
    page,
  }) => {
    await page.goto('/nodes?scenario=multi-region');
    await page.getByRole('button', { name: /Continue with Corp SSO/ }).click();

    await expect(page.getByText('Choose a region')).toBeVisible();
    await page.getByRole('button', { name: /lab-2/ }).click();

    await expect(page.getByRole('dialog', { name: 'Select a project' })).toBeVisible();
    await chooseProject(page);
    await expect(page.getByText(/\d+ nodes/)).toBeVisible();

    await page.getByRole('button', { name: 'Region lab-2' }).click();
    await page.getByRole('menuitem', { name: /lab-3/ }).click();

    // The project is not tied to a region, so it stays selected across the switch.
    await expect(page.getByRole('button', { name: 'Region lab-3' })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(PROJECT) })).toBeVisible();
    await expect(page.getByText(/\d+ nodes/)).toBeVisible();
    await expect(page).toHaveURL(/\/nodes\/lab-3(\?|$)/);
  });

  test('a link with a region skips the chooser and survives sign-in', async ({ page }) => {
    await page.goto('/nodes/lab-3?scenario=multi-region');
    await page.getByRole('button', { name: /Continue with Corp SSO/ }).click();

    await expect(page.getByText('Choose a region')).toBeHidden();
    await chooseProject(page);
    await expect(page.getByRole('button', { name: 'Region lab-3' })).toBeVisible();
    await expect(page).toHaveURL(/\/nodes\/lab-3(\?|$)/);
  });

  test('follows the region in the URL when it changes', async ({ page }) => {
    await page.goto('/nodes/lab-2?scenario=multi-region');
    await page.getByRole('button', { name: /Continue with Corp SSO/ }).click();
    await chooseProject(page);
    await expect(page.getByRole('button', { name: 'Region lab-2' })).toBeVisible();

    await page.goto('/nodes/lab-3');
    await expect(page.getByRole('button', { name: 'Region lab-3' })).toBeVisible();
    await expect(page.getByText(/\d+ nodes/)).toBeVisible();
  });

  test('a URL with no region goes to the one used last', async ({ page }) => {
    await page.goto('/nodes?scenario=multi-region');
    await page.getByRole('button', { name: /Continue with Corp SSO/ }).click();
    await page.getByRole('button', { name: /lab-2/ }).click();
    await chooseProject(page);
    await expect(page.getByRole('button', { name: 'Region lab-2' })).toBeVisible();

    await page.goto('/nodes');
    await expect(page).toHaveURL(/\/nodes\/lab-2(\?|$)/);
    await expect(page.getByText(/\d+ nodes/)).toBeVisible();
  });

  test('an unknown region offers the real ones', async ({ page }) => {
    await page.goto('/nodes/nowhere?scenario=multi-region');
    await page.getByRole('button', { name: /Continue with Corp SSO/ }).click();

    await expect(page.getByText(/Region nowhere is not available/)).toBeVisible();
    await page.getByRole('button', { name: /lab-2/ }).click();
    await expect(page).toHaveURL(/\/nodes\/lab-2(\?|$)/);
  });
});

test.describe('branding', () => {
  test('the tab icon is the brand mark, served as an SVG', async ({ page }) => {
    await page.goto('/login?scenario=default');
    const icon = page.locator('link[rel="icon"]');
    await expect(icon).toHaveAttribute('type', 'image/svg+xml');
    const href = await icon.getAttribute('href');
    const response = await page.request.get(href!);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('image/svg+xml');
  });
});

test.describe('sign-in failures', () => {
  test('a rejected sign-in returns to the login page and says so', async ({ page }) => {
    await page.goto('/nodes?scenario=sign-in-fails');
    await page.getByRole('button', { name: /Continue with Corp SSO/ }).click();

    await expect(page).toHaveURL(/\/login\?error=login_failed/);
    await expect(page.getByRole('alert')).toHaveText(/Sign-in could not be completed/);
    // Still signed out, and able to try again.
    await expect(page.getByRole('button', { name: /Continue with Corp SSO/ })).toBeVisible();
  });

  test('an expired callback explains itself on the login page', async ({ page }) => {
    await page.goto('/login?error=login_expired&next=%2Fnodes&scenario=default');
    await expect(page.getByRole('alert')).toHaveText(/expired or was not started from this page/);
  });
});

test.describe('fleet view', () => {
  test('signs in, scopes to a project and lists nodes', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    await expect(page.getByText(/\d+ nodes/)).toBeVisible();
    for (const header of [
      'Name',
      'UUID',
      'Resource class',
      'Provision state',
      'Lessee',
      'Maintenance',
      'Instance UUID',
      'Instance name',
    ]) {
      await expect(page.getByRole('columnheader', { name: header, exact: true })).toBeVisible();
    }
  });

  test('column headings stay over their cells when the table scrolls sideways', async ({ page }) => {
    // Narrow enough that the columns' minimum widths overflow the container.
    await page.setViewportSize({ width: 900, height: 800 });
    await signIn(page);
    await chooseProject(page);
    await expect(page.getByText(/\d+ nodes/)).toBeVisible();

    const headers = page.getByRole('columnheader');
    const cells = page.getByRole('row').nth(1).getByRole('cell');
    await expect(headers.first()).toBeVisible();
    await expect(cells.first()).toBeVisible();
    const count = await headers.count();
    await expect(cells).toHaveCount(count);
    for (let index = 0; index < count; index++) {
      const header = await headers.nth(index).boundingBox();
      const cell = await cells.nth(index).boundingBox();
      expect(cell!.x).toBeCloseTo(header!.x, 0);
      expect(cell!.width).toBeCloseTo(header!.width, 0);
    }
  });

  test('a node in maintenance shows its reason in the Maintenance column', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await expect(page.getByText(/\d+ nodes/)).toBeVisible();

    // There is no separate reason column to take up room.
    await expect(page.getByRole('columnheader', { name: 'Maintenance reason' })).toHaveCount(0);

    await page.getByRole('button', { name: 'All nodes' }).click();
    await page.getByRole('menuitem', { name: 'In maintenance only' }).click();

    // The fixtures give some maintenance nodes a reason and leave others without.
    const reasons = page
      .getByRole('cell')
      .filter({ hasText: /^(Awaiting DIMM|Failed disk|Held for|Suspected PSU)/ });
    const bare = page.getByRole('cell').filter({ hasText: /^maintenance$/ });
    await expect(reasons.first()).toBeVisible();
    await expect(bare.first()).toBeVisible();
    // The full reason is on hover for when it is truncated.
    await reasons.first().hover();
    await expect(page.getByRole('tooltip').first()).toContainText(/\w/);
  });

  test('searching narrows the fleet and can be reset', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    const counter = page.getByTestId('node-count');
    // Wait for the fleet to finish loading before capturing the baseline count.
    await expect(counter).not.toHaveText('0');
    const total = await counter.innerText();

    await page.getByLabel('Search nodes').fill('west3');
    await expect(counter).not.toHaveText(total);
    expect(count(await counter.innerText())).toBeGreaterThan(0);
    expect(count(await counter.innerText())).toBeLessThan(count(total));

    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(counter).toHaveText(total);
  });

  test('filters by resource class', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    const counter = page.getByTestId('node-count');
    await expect(counter).not.toHaveText('0');
    const total = await counter.innerText();

    await page.getByRole('button', { name: 'Resource class', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: /^baremetal-gpu/ }).click();
    await page.keyboard.press('Escape');
    await expect(counter).not.toHaveText(total);
    expect(count(await counter.innerText())).toBeGreaterThan(0);

    // The table is virtualized, so this checks the rendered rows, which is enough.
    const columnIndex = await page
      .getByRole('columnheader')
      .evaluateAll((headers) =>
        headers.findIndex((header) => header.textContent?.includes('Resource class')),
      );
    const shown = await page
      .getByRole('row')
      .filter({ has: page.getByRole('cell') })
      .evaluateAll(
        (rows, index) => rows.map((row) => row.querySelectorAll('[role=cell]')[index]?.textContent?.trim()),
        columnIndex,
      );
    expect(new Set(shown)).toEqual(new Set(['baremetal-gpu']));

    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(counter).toHaveText(total);
  });

  test('exports the filtered, sorted fleet as CSV with every column', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    const counter = page.getByTestId('node-count');
    await expect(counter).not.toHaveText('0');
    const total = await counter.innerText();
    await page.getByLabel('Search nodes').fill('west3');
    // Filtering runs on a deferred value, so wait for it before reading the count.
    await expect(counter).not.toHaveText(total);
    const matches = count(await counter.innerText());
    expect(matches).toBeGreaterThan(0);

    // A hidden column is still exported.
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Instance name' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('columnheader', { name: 'Instance name', exact: true })).toBeHidden();

    async function exportCsv() {
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export CSV' }).click();
      const file = await download;
      const stream = await file.createReadStream();
      let text = '';
      for await (const chunk of stream) text += chunk;
      const [header, ...rows] = text
        .replace(/^\uFEFF/, '')
        .trimEnd()
        .split('\r\n');
      return { filename: file.suggestedFilename(), header, rows };
    }

    // The table starts sorted by name ascending.
    const ascending = await exportCsv();
    expect(ascending.filename).toMatch(/^nodes-lab-1-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(ascending.header).toBe(
      'Name,UUID,Resource class,Provision state,Power,Lessee,Maintenance,Maintenance reason,Instance UUID,Instance name',
    );
    expect(ascending.rows).toHaveLength(matches);
    for (const row of ascending.rows) expect(row).toContain('west3');

    await page.getByRole('button', { name: 'Sort by Name' }).click();
    const firstShown = (await page.getByRole('row').getByRole('link').first().innerText()).trim();
    const descending = await exportCsv();
    expect(descending.rows.map((row) => row.split(',')[0])).toEqual(
      ascending.rows.map((row) => row.split(',')[0]).reverse(),
    );
    expect(descending.rows[0]!.split(',')[0]).toBe(firstShown);
  });
});

test.describe('node detail', () => {
  test('shows the node, and every tab is reachable by URL', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await openFirstNode(page);

    await expect(page.getByText('Extra', { exact: true })).toBeVisible();
    await expect(page.getByText(/^asset_tag$|^Nothing in this node/).first()).toBeVisible();

    const uuid = new URL(page.url()).pathname.split('/').pop()!;
    for (const [tab, heading] of [
      ['ports', /the switch port it is cabled to/],
      ['inventory', /Network interfaces/],
      ['bios', /Settings as last read by Ironic/],
      ['firmware', /Firmware versions as last reported/],
      ['runbooks', /Runbooks are predefined step sequences/],
    ] as const) {
      await page.goto(`/nodes/lab-1/${uuid}/${tab}`);
      await expect(page.getByText(heading)).toBeVisible();
    }
  });

  test('puts the resource class with the identity and the BMC address under management', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await openFirstNode(page);

    // The nearest ancestor of the title that holds a field list is its card.
    const card = (title: string) =>
      page.getByText(title, { exact: true }).locator('xpath=ancestor::div[.//dl][1]');
    await expect(card('Identity and state').getByText('Resource class', { exact: true })).toBeVisible();
    await expect(card('Management').getByText('Resource class', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Maintenance reason', { exact: true })).toHaveCount(0);
    await expect(card('Management').getByText('BMC address', { exact: true })).toBeVisible();
    await expect(card('Management').getByText(/^https:\/\/bmc-.*\.example\.invalid$/)).toBeVisible();
  });

  test('names PCI devices from pci.ids and leaves bridges out', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await openFirstNode(page);

    const uuid = new URL(page.url()).pathname.split('/').pop()!;
    await page.goto(`/nodes/lab-1/${uuid}/inventory`);

    const table = page.getByRole('table', { name: 'PCI devices' });
    await expect(table.getByText('MT2892 Family [ConnectX-6 Dx]').first()).toBeVisible();
    await expect(table.getByText('Mellanox Technologies').first()).toBeVisible();
    // Unknown to pci.ids, so it falls back to the raw ids.
    await expect(table.getByText('feed:0001')).toBeVisible();
    await expect(table.getByText(/Root Complex|GPP Bridge/)).toHaveCount(0);
    await expect(page.getByText(/\d+ bridges hidden/)).toBeVisible();

    // Rows are separate grids, so a long name must not push its row's columns out of line.
    const rows = table.getByRole('row');
    const count = await rows.count();
    for (let column = 0; column < 6; column += 1) {
      const lefts = new Set<number>();
      for (let row = 1; row < count; row += 1) {
        const box = await rows.nth(row).getByRole('cell').nth(column).boundingBox();
        lefts.add(Math.round(box!.x));
      }
      expect(lefts.size, `column ${column} is aligned across rows`).toBe(1);
    }
  });

  /**
   * A node in the scoped project: inspected with the current Redfish inventory shape,
   * inspected with the older one, or never inspected at all.
   */
  async function nodeWithInventory(page: Page, kind: 'current' | 'older' | 'none'): Promise<string> {
    return page.evaluate((wanted) => {
      const backend = window.__mockBackend!;
      const scope = backend.getSession().scope!.projectId;
      const node = backend.fixtures.nodes.find((candidate) => {
        // Switches have their own inventory layout, covered on its own below.
        if (candidate.owner !== scope || candidate.driver === 'cisco_nxos') return false;
        const stored = backend.fixtures.inventory.get(candidate.uuid);
        if (!stored) return wanted === 'none';
        if (wanted === 'none') return false;
        return (stored.inventory.cpu?.socket_count != null) === (wanted === 'current');
      });
      if (!node) throw new Error(`no ${wanted} inventory node in the scoped project`);
      return node.uuid;
    }, kind);
  }

  for (const kind of ['current', 'older'] as const) {
    test(`reads the ${kind} inventory shape and says when it was collected`, async ({ page }) => {
      await signIn(page);
      await chooseProject(page);
      await page.goto(`/nodes/lab-1/${await nodeWithInventory(page, kind)}/inventory`);

      await expect(page.getByText(/^Collected by the inspection that finished \d+[smhd] ago$/)).toBeVisible();

      const cpu = page.getByText('CPU', { exact: true }).locator('xpath=ancestor::div[.//dl][1]');
      for (const label of ['Sockets', 'Cores', 'Threads']) {
        await expect(cpu.getByText(label, { exact: true })).toHaveCount(kind === 'current' ? 1 : 0);
      }
      await expect(cpu.getByText('Logical cores', { exact: true })).toHaveCount(kind === 'current' ? 0 : 1);

      // Class, names and ids read the same whichever form Ironic stored them in.
      const table = page.getByRole('table', { name: 'PCI devices' });
      await expect(table.getByText('Network controller').first()).toBeVisible();
      await expect(table.getByText('Mass storage controller').first()).toBeVisible();
      await expect(table.getByText('MT2892 Family [ConnectX-6 Dx]').first()).toBeVisible();
      await expect(
        table.getByText('BCM57414 NetXtreme-E 10Gb/25Gb RDMA Ethernet Controller').first(),
      ).toBeVisible();
      await expect(table.getByText('15b3:101d').first()).toBeVisible();
      // The first column is the class: every one of them in words, none in a raw enum form.
      const classes = await table
        .getByRole('row')
        .locator('[role="cell"][aria-colindex="1"]')
        .allInnerTexts();
      expect(classes.length).toBeGreaterThan(0);
      for (const label of classes) expect(label).toMatch(/^[A-Z][a-z]*( [a-z]+)*$/);
      await expect(page.getByText(/\d+ bridges hidden/)).toBeVisible();
    });
  }

  test('shows a switch its ports with transceivers and its parts, not disks or PCI devices', async ({
    page,
  }) => {
    await signIn(page);
    // Switches can sit in any owner project, so scope to whichever holds the first one.
    const target = await page.evaluate(() => {
      const backend = window.__mockBackend!;
      const node = backend.fixtures.nodes.find((candidate) => candidate.driver === 'cisco_nxos');
      if (!node) throw new Error('no switch in the fleet');
      const owner = backend.fixtures.projects.find((project) => project.id === node.owner)!;
      return { uuid: node.uuid, project: owner.name };
    });
    await chooseProject(page, target.project);
    await page.goto(`/nodes/lab-1/${target.uuid}/inventory`);

    const ports = page.getByRole('table', { name: 'Network interfaces' });
    await expect(ports.getByRole('columnheader', { name: 'Transceiver' })).toBeVisible();
    await expect(ports.getByRole('columnheader', { name: 'LLDP switch' })).toHaveCount(0);
    await expect(page.getByText(/^\d+ of 54 ports have a transceiver$/)).toBeVisible();
    // Port numbers sort by value, not as text.
    const names = await ports.locator('[role="cell"][aria-colindex="1"]').allInnerTexts();
    expect(names.slice(0, 3)).toEqual(['Ethernet1/1', 'Ethernet1/2', 'Ethernet1/3']);
    // Sorting uses a padded key, but search still matches the name as written.
    await page.getByLabel('Filter ports…').fill('Ethernet1/5');
    await expect(ports.locator('[role="cell"][aria-colindex="1"]').first()).toHaveText('Ethernet1/5');
    await page.getByLabel('Filter ports…').fill('');

    await page.getByRole('group', { name: 'Ports to show' }).getByRole('button', { name: 'empty' }).click();
    const types = await ports.locator('[role="cell"][aria-colindex="3"]').allInnerTexts();
    expect(types.length).toBeGreaterThan(0);
    for (const type of types) expect(type).toBe('Empty');

    const parts = page.getByRole('table', { name: 'Components' });
    await expect(parts.getByText('Chassis', { exact: true })).toBeVisible();
    await expect(parts.getByText('NXA-PAC-650W-PE').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Disks' })).toHaveCount(0);
    await expect(page.getByRole('table', { name: 'PCI devices' })).toHaveCount(0);
  });

  test('a node never inspected says so, with no collection time', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await page.goto(`/nodes/lab-1/${await nodeWithInventory(page, 'none')}/inventory`);

    await expect(page.getByText('No inventory stored for this node')).toBeVisible();
    await expect(page.getByText(/Collected by the inspection/)).toHaveCount(0);
  });

  test('sets and clears maintenance mode with a reason', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await page.evaluate(() => {
      const backend = window.__mockBackend!;
      const project = backend.getSession().scope!.projectId;
      return backend.fixtures.nodes.find((node) => node.owner === project && !node.maintenance)!.uuid;
    });
    await openNodeMatching(page, uuid);

    await page.getByRole('button', { name: 'Set maintenance' }).click();
    await page.getByRole('button', { name: 'Hardware fault, awaiting parts' }).click();
    await page.getByRole('button', { name: 'Set maintenance', exact: true }).last().click();

    await expect(page.getByText('In maintenance.')).toBeVisible();
    await expect(page.getByText('Hardware fault, awaiting parts').first()).toBeVisible();

    await page.getByRole('button', { name: 'Clear maintenance' }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Clear maintenance' }).click();
    await expect(page.getByText('In maintenance.')).toBeHidden();
  });

  test('sets the allowed extra fields, creating one the node does not have', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await openFirstNode(page);

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit node details' });
    // Only the configured fields are offered, nothing free-form.
    await expect(dialog.getByRole('textbox')).toHaveCount(3);
    await expect(dialog.getByLabel('external_cmdb_id')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();

    await dialog.getByLabel('rack', { exact: true }).fill('R-42');
    await dialog.getByLabel('position', { exact: true }).fill('17');
    await dialog.getByRole('button', { name: 'Save' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText('R-42')).toBeVisible();
    await expect(page.getByText('17', { exact: true })).toBeVisible();
  });

  test('a hard power action on a deployed node requires typing the node name', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    // Pick a node that is running an instance, which is what triggers the extra step.
    const name = await openNodeMatching(page, 'web-');

    await page.getByRole('button', { name: 'Power' }).click();
    await page.getByRole('menuitem', { name: 'Reboot (hard)' }).click();

    const confirm = page.getByRole('button', { name: 'Reboot (hard)' });
    await expect(confirm).toBeDisabled();
    await page.getByRole('textbox').fill(name);
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(page.getByText('rebooting').first()).toBeVisible();
  });

  test('runs a runbook and reports progress', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const nodeName = await openNodeMatching(page, 'web-');
    await page.getByRole('link', { name: 'Runbooks' }).click();

    await page.getByRole('button', { name: 'Run runbook' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox').check();

    const nameField = dialog.getByRole('textbox');
    if (await nameField.isVisible()) await nameField.fill(nodeName);
    await dialog.getByRole('button', { name: 'Run runbook' }).click();

    await expect(page.getByText(/A service operation is running/)).toBeVisible();
  });

  test('enables a graphical console and exposes the proxy URL', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await openFirstNode(page);

    await page.getByRole('button', { name: 'Enable console' }).click();
    await expect(page.getByRole('button', { name: 'Console ready' })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: 'Console ready' }).click();
    const [consoleWindow] = await Promise.all([
      page.context().waitForEvent('page'),
      page.getByRole('menuitem', { name: 'Open console window' }).click(),
    ]);
    await expect(consoleWindow.getByText(/graphical console/)).toBeVisible();
  });
});

test.describe('deep links', () => {
  test('a node link resolves its own project when none is selected', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    // A node in a project other than the one currently scoped.
    const target = await page.evaluate(() => {
      const backend = window.__mockBackend!;
      const current = backend.getSession().scope!.projectId;
      const node = backend.fixtures.nodes.find((candidate) => candidate.owner !== current)!;
      const project = backend.fixtures.projects.find((candidate) => candidate.id === node.owner)!;
      return { uuid: node.uuid, projectName: project.name };
    });

    await page.goto(`/nodes/lab-1/${target.uuid}`);
    await expect(page.getByRole('button', { name: new RegExp(target.projectName) })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText(target.uuid).first()).toBeVisible();
  });

  test('an unknown uuid explains that it was not found anywhere', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    await page.goto('/nodes/lab-1/ffffffff-ffff-4fff-afff-ffffffffffff');
    await expect(page.getByText('Node not found in any of your projects')).toBeVisible({
      timeout: 20_000,
    });
  });
});

test.describe('capability gating', () => {
  test('hides features a legacy Ironic cannot serve', async ({ page }) => {
    await signIn(page, 'legacy');
    await chooseProject(page);
    await openFirstNode(page);

    await expect(page.getByText('Ironic 1.85')).toBeVisible();
    // Present as text but not navigable, with an explanation on hover.
    await expect(page.getByRole('link', { name: 'Firmware' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Runbooks' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Inventory' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Console' })).toBeDisabled();
  });
});

test.describe('SupportAssist', () => {
  /** A Dell node on the idrac driver, which is the only kind that can collect one. */
  async function idracNodeUuid(page: Page): Promise<string> {
    return page.evaluate(() => {
      const backend = window.__mockBackend!;
      const current = backend.getSession().scope!.projectId;
      const node = backend.fixtures.nodes.find(
        (candidate) => candidate.owner === current && candidate.driver === 'idrac',
      );
      if (!node) throw new Error('no idrac node in the scoped project');
      return node.uuid;
    });
  }

  test('disables collection and explains a missing trust runbook', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.goto(`/nodes/lab-1/${uuid}`);
    await expect(page.getByRole('link', { name: 'SupportAssist', exact: true })).toBeVisible();
    await page.evaluate(() => {
      const runbooks = window.__mockBackend!.fixtures.runbooks;
      runbooks.splice(
        runbooks.findIndex((runbook) => runbook.name === 'supportassist-client-trust'),
        1,
      );
    });
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeDisabled();
    await expect(page.getByText('Runbook supportassist-client-trust does not exist.')).toBeVisible();
  });

  test('confirms leaving during preparation and stops collection only when confirmed', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.goto(`/nodes/lab-1/${uuid}`);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
    await page.evaluate((uuid) => {
      const backend = window.__mockBackend!;
      const node = backend.fixtures.nodes.find((candidate) => candidate.uuid === uuid)!;
      const runbook = backend.fixtures.runbooks.find(
        (candidate) => candidate.name === 'supportassist-client-trust',
      )!;
      Object.assign(node, {
        provision_state: 'manageable',
        target_provision_state: null,
        maintenance: false,
        traits: runbook.traits,
      });
      backend.fixtures.supportAssistTrust.set(uuid, false);
    }, uuid);
    const collections: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith(`/${uuid}/support-assist`)) {
        collections.push(request.url());
      }
    });
    await page.getByRole('button', { name: 'Collect bundle' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Start collection' }).click();
    await expect(page.getByRole('dialog').getByRole('status')).toContainText(
      'Running supportassist-client-trust',
    );
    await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
    page.once('dialog', async (dialog) => {
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toContain(
        'Certificate provisioning already submitted to Ironic will continue',
      );
      expect(dialog.message()).toContain('bundle collection will not start');
      await dialog.dismiss();
    });
    await page.getByRole('link', { name: 'All nodes', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${uuid}/support-assist$`));
    await expect(page.getByRole('status')).toContainText('Running supportassist-client-trust');
    page.once('dialog', (dialog) => dialog.accept());
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/${uuid}$`));
    await expect(page.getByText('Running supportassist-client-trust. Keep this page open…')).toHaveCount(0);
    await expect(page.getByText('Could not start the collection')).toHaveCount(0);
    expect(await page.evaluate((uuid) => window.__mockBackend!.getNode(uuid).provision_state, uuid)).toBe(
      'cleaning',
    );
    await expect
      .poll(() => page.evaluate((uuid) => window.__mockBackend!.getNode(uuid).provision_state, uuid), {
        timeout: 30_000,
      })
      .toBe('manageable');
    expect(collections).toHaveLength(0);
  });

  for (const state of ['active', 'manageable'] as const) {
    test(`prepares missing trust through the existing runbook from ${state}`, async ({ page }) => {
      test.setTimeout(90_000);
      await signIn(page);
      await chooseProject(page);
      const uuid = await idracNodeUuid(page);
      await page.goto(`/nodes/lab-1/${uuid}/support-assist`);
      await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
      await page.evaluate(
        ({ uuid, state }) => {
          const backend = window.__mockBackend!;
          const node = backend.fixtures.nodes.find((candidate) => candidate.uuid === uuid)!;
          const runbook = backend.fixtures.runbooks.find(
            (candidate) => candidate.name === 'supportassist-client-trust',
          )!;
          node.provision_state = state;
          node.target_provision_state = null;
          node.maintenance = false;
          node.traits = runbook.traits;
          backend.fixtures.supportAssistTrust.set(uuid, false);
        },
        { uuid, state },
      );
      await page.getByRole('button', { name: 'Collect bundle' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Start collection' }).click();
      await expect(page.getByRole('dialog').getByRole('status')).toContainText(
        'Running supportassist-client-trust',
      );
      if (state === 'active') {
        await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
        page.once('dialog', (dialog) => dialog.dismiss());
        await page.getByRole('link', { name: 'All nodes', exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/${uuid}/support-assist$`));
      }
      await expect(page).toHaveURL(/task_monitor=/, { timeout: 60_000 });
      expect(
        await page.evaluate(
          (uuid) => ({
            ready: window.__mockBackend!.supportAssistTrust(uuid).ready,
            state: window.__mockBackend!.getNode(uuid).provision_state,
          }),
          uuid,
        ),
      ).toEqual({ ready: true, state });
    });
  }

  test('stops when missing trust cannot be prepared in the current node state', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.goto(`/nodes/lab-1/${uuid}/support-assist`);
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
    await page.evaluate((uuid) => {
      const backend = window.__mockBackend!;
      const node = backend.fixtures.nodes.find((candidate) => candidate.uuid === uuid)!;
      node.provision_state = 'available';
      node.target_provision_state = null;
      node.maintenance = false;
      backend.fixtures.supportAssistTrust.set(uuid, false);
    }, uuid);
    await page.getByRole('button', { name: 'Collect bundle' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Start collection' }).click();
    await expect(page.getByText(/Trust is missing.*current state: available/)).toBeVisible();
    await expect(page).not.toHaveURL(/task_monitor=/);
    expect(await page.evaluate((uuid) => window.__mockBackend!.getNode(uuid).provision_state, uuid)).toBe(
      'available',
    );
  });

  test('starts collection, polls the returned handle and lists a downloadable node archive', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await chooseProject(page);
    await page.goto(`/nodes/lab-1/${await idracNodeUuid(page)}/support-assist`);
    await expect(page.getByText('Accepted', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Collect bundle' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/HWData/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Start collection' }).click();
    await expect(page.getByText('Collection in progress. Checking every 10 seconds.')).toBeVisible();
    await expect(page).toHaveURL(/task_monitor=/);
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeDisabled();
    // Leaving and returning keeps the monitor in the link without starting another job.
    const task = new URL(page.url()).searchParams.get('task_monitor')!;
    await page.getByRole('link', { name: 'Overview', exact: true }).click();
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await page.getByRole('textbox', { name: 'Resume a job' }).fill(task);
    await page.getByRole('button', { name: 'Poll job', exact: true }).click();
    await expect(page.getByText('Collection job completed. The new archive is listed below.')).toBeVisible({
      timeout: 90_000,
    });
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Refresh archives' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Modified', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '22 B', exact: true })).toBeVisible();
    const downloadUrl = await page.getByRole('link', { name: 'Download', exact: true }).getAttribute('href');
    expect(downloadUrl).toMatch(/\/support-assist\/archives\/TSR[0-9]{14}_[A-Za-z0-9]+\.zip$/);
    // MSW skips native download navigation; verify its response via fetch instead.
    // The BFF tests exercise the real HTTP attachment and streamed cancellation.
    const archive = await page.evaluate(async (url) => {
      const response = await fetch(url!);
      return {
        status: response.status,
        disposition: response.headers.get('content-disposition'),
        type: response.headers.get('content-type'),
        body: Array.from(new Uint8Array(await response.arrayBuffer())),
      };
    }, downloadUrl);
    expect(archive.status).toBe(200);
    expect(archive.type).toBe('application/zip');
    expect(archive.disposition).toMatch(/^attachment; filename="TSR[0-9]{14}_[A-Za-z0-9]+\.zip"$/);
    expect(archive.body).toEqual([80, 75, 5, 6, ...Array(18).fill(0)]);
    await page.getByRole('button', { name: 'Stop tracking this job' }).click();
    await expect(page).not.toHaveURL(/task_monitor=/);
    await expect(page.getByText('Collection job', { exact: true })).toBeHidden();
  });
  test('lets an operator stop tracking a job handle Ironic cannot poll', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await page.goto(
      `/nodes/lab-1/${await idracNodeUuid(page)}/support-assist?task_monitor=${encodeURIComponent('/not/a/job')}`,
    );
    await expect(page.getByText(/Ironic cannot poll this job handle/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeDisabled();
    await page.getByRole('button', { name: 'Stop tracking this job' }).click();
    await expect(page).not.toHaveURL(/task_monitor=/);
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
  });

  test('keeps the tab and explains missing vendor passthru permission', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/vendor-passthru/methods')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: {
                  code: 'forbidden',
                  message: 'Access was denied to the following resource: baremetal:node:vendor_passthru',
                },
              }),
              { status: 403, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return original(input, init);
      };
    });
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await expect(page.getByText('You don’t have SupportAssist access on this node')).toBeVisible();
    await expect(page.getByText(/default policy grants it only to system administrators/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toHaveCount(0);
  });
  test('shows unconfigured archives as information while collection remains available', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/support-assist/archives')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: {
                  code: 'unsupported',
                  message: 'Archive downloads are not configured for this region.',
                },
              }),
              { status: 406, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return original(input, init);
      };
    });
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await expect(page.getByText('Archive downloads are not configured for this region.')).toBeVisible();
    await expect(page.getByText('Could not list archives')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Refresh archives' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
  });

  test('does not wait for a new archive when resuming a job that has already finished', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    const taskMonitor = '/redfish/v1/Managers/iDRAC.Embedded.1/Oem/Dell/Jobs/JID_123';
    await page.evaluate((taskMonitor) => {
      const original = window.fetch;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/support-assist/job')) {
          return Promise.resolve(
            Response.json({
              task_monitor: taskMonitor,
              is_processing: false,
              task_state: 'Completed',
              task_status: 'OK',
              percent_complete: 100,
              job_state: 'Completed',
              messages: [],
            }),
          );
        }
        if (url.endsWith('/support-assist/archives')) {
          return Promise.resolve(
            Response.json([
              { name: 'TSR20260102120000_ABC1234.zip', modified: '2026-01-02T12:00:00.000Z', size: 22 },
            ]),
          );
        }
        return original(input, init);
      };
    }, taskMonitor);
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await page.getByRole('textbox', { name: 'Resume a job' }).fill(taskMonitor);
    await page.getByRole('button', { name: 'Poll job', exact: true }).click();
    // Its archive may be the one already listed, so there is no baseline to tell a new one apart.
    await expect(
      page.getByText('Collection job completed. Refresh the archive list if the new archive is not shown.'),
    ).toBeVisible();
    await expect(page.getByText(/Checking every 10 seconds/)).toHaveCount(0);
  });

  /**
   * Stubs a resumed job that reports running for `runningPolls` polls, then Completed. Its archive is in
   * storage from poll `uploadedAtPoll` on. `failFirstList` fails the first archive list. `listDuringFirstPoll`
   * holds the first list until the first poll is sent, then answers it before that poll's answer arrives.
   */
  async function stubResumedJob(
    page: Page,
    taskMonitor: string,
    config: {
      runningPolls: number;
      uploadedAtPoll: number;
      failFirstList?: boolean;
      listDuringFirstPoll?: boolean;
    },
  ) {
    await page.evaluate(
      ({ taskMonitor, config }) => {
        let polls = 0;
        let lists = 0;
        let firstPoll!: () => void;
        const firstPollSent = new Promise<void>((resolve) => (firstPoll = resolve));
        const original = window.fetch;
        window.fetch = async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url.endsWith('/support-assist/job')) {
            polls += 1;
            const running = polls <= config.runningPolls;
            firstPoll();
            // Lets the released list arrive first, the order response times alone would misread.
            if (config.listDuringFirstPoll && polls === 1)
              await new Promise((resolve) => setTimeout(resolve, 500));
            return Response.json({
              task_monitor: taskMonitor,
              is_processing: running,
              task_state: running ? 'Running' : 'Completed',
              task_status: 'OK',
              percent_complete: running ? 50 : 100,
              job_state: running ? 'Running' : 'Completed',
              messages: [],
            });
          }
          if (url.endsWith('/support-assist/archives')) {
            lists += 1;
            if (config.listDuringFirstPoll && lists === 1) await firstPollSent;
            if (config.failFirstList && lists === 1) {
              return Response.json(
                {
                  error: { code: 'upstream_error', message: 'SupportAssist archive storage is unavailable.' },
                },
                { status: 502 },
              );
            }
            const older = {
              name: 'TSR20260101120000_ABC1234.zip',
              modified: '2026-01-01T12:00:00.000Z',
              size: 22,
            };
            const newer = {
              name: 'TSR20260102120000_ABC1234.zip',
              modified: '2026-01-02T12:00:00.000Z',
              size: 22,
            };
            return Response.json(polls >= config.uploadedAtPoll ? [newer, older] : [older]);
          }
          return original(input, init);
        };
      },
      { taskMonitor, config },
    );
  }

  test('retries a failed archive list so a resumed running job still awaits its archive', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    const taskMonitor = '/redfish/v1/Managers/iDRAC.Embedded.1/Oem/Dell/Jobs/JID_456';
    // Polls 1 and 2 report running; the archive lands with the completed third poll.
    await stubResumedJob(page, taskMonitor, { runningPolls: 2, uploadedAtPoll: 3, failFirstList: true });
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await expect(page.getByText('Could not list archives')).toBeVisible();
    await page.getByRole('textbox', { name: 'Resume a job' }).fill(taskMonitor);
    await page.getByRole('button', { name: 'Poll job', exact: true }).click();
    // The running job retries the list without a click, so it has a baseline when it completes.
    await expect(page.getByRole('cell', { name: 'TSR20260101120000_ABC1234.zip' })).toBeVisible();
    await expect(page.getByText('Collection job completed. The new archive is listed below.')).toBeVisible({
      timeout: 40_000,
    });
  });

  test('does not take a baseline from a list that arrived while the running poll was in flight', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    const taskMonitor = '/redfish/v1/Managers/iDRAC.Embedded.1/Oem/Dell/Jobs/JID_789';
    // Poll 1 is sent, the upload lands and the list loads, then poll 1 answers running; poll 2 reports
    // Completed. The list arrived before that running answer but after the poll was sent.
    await stubResumedJob(page, taskMonitor, {
      runningPolls: 1,
      uploadedAtPoll: 1,
      listDuringFirstPoll: true,
    });
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await page.getByRole('textbox', { name: 'Resume a job' }).fill(taskMonitor);
    await page.getByRole('button', { name: 'Poll job', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'TSR20260102120000_ABC1234.zip' })).toBeVisible();
    // That list already holds this job's archive, so treating it as the baseline would wait for a
    // "new" archive that never comes.
    await expect(
      page.getByText('Collection job completed. Refresh the archive list if the new archive is not shown.'),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/Checking every 10 seconds/)).toHaveCount(0);
  });

  test('re-checks access before downloading so an error is never saved as the ZIP', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    const name = 'TSR20260102120000_ABC1234.zip';
    // 'listed' stubs one archive, 'gone' an empty list, 'backend' lets the mock backend answer.
    await page.evaluate((name) => {
      const state = window as unknown as { __archives: 'listed' | 'gone' | 'backend' };
      state.__archives = 'listed';
      const original = window.fetch;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/support-assist/archives') && state.__archives !== 'backend') {
          return Promise.resolve(
            Response.json(
              state.__archives === 'listed' ? [{ name, modified: '2026-01-02T12:00:00.000Z', size: 22 }] : [],
            ),
          );
        }
        return original(input, init);
      };
    }, name);
    const setArchives = (mode: 'listed' | 'gone' | 'backend') =>
      page.evaluate((mode) => {
        (window as unknown as { __archives: string }).__archives = mode;
      }, mode);
    let downloads = 0;
    page.on('download', () => (downloads += 1));
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    const link = page.getByRole('link', { name: 'Download', exact: true });

    // A listed archive hands over to a native download. Neither MSW nor page.route sees that request
    // (the mock has no BFF to serve it), so only its start is checked; the BFF tests cover the response.
    const download = page.waitForEvent('download');
    await link.click();
    expect((await download).suggestedFilename()).toBe(name);
    await (await download).cancel();

    // An archive deleted since the list loaded says so instead of downloading a 404.
    await setArchives('gone');
    await link.click();
    await expect(page.getByText('This archive is no longer available.')).toBeVisible();
    await expect(page.getByText('No archives found for this node.')).toBeVisible();

    // An expired session goes to sign-in instead of saving the 401 as a ZIP.
    await setArchives('listed');
    await page.getByRole('button', { name: 'Refresh archives' }).click();
    await setArchives('backend');
    await page.evaluate(() => window.__mockBackend!.logout());
    await link.click();
    await expect(page).toHaveURL(/\/login/);
    expect(downloads).toBe(1);
  });

  test('auto-accepts on start and finds an archive after a job first reports completion', async ({
    page,
  }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.goto(`/nodes/lab-1/${uuid}`);
    await page.waitForFunction(() => Boolean(window.__mockBackend));
    await page.evaluate((uuid) => {
      const backend = window.__mockBackend!;
      backend.fixtures.supportAssistEula.set(uuid, false);
      const original = window.fetch;
      const taskMonitor = '/redfish/v1/TaskService/Tasks/fast-job';
      let archiveRequests = 0;
      window.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/support-assist/eula') && init?.method === 'GET') {
          return Response.json({ ...backend.supportAssistEula(uuid), auto_accept: true });
        }
        if (url.endsWith('/support-assist') && init?.method === 'POST') {
          backend.acceptSupportAssistEula(uuid);
          return Response.json({ task_monitor: taskMonitor });
        }
        if (url.endsWith('/support-assist/job')) {
          return Response.json({
            task_monitor: taskMonitor,
            is_processing: false,
            task_state: 'Completed',
            task_status: 'OK',
            percent_complete: 100,
            job_state: 'Completed',
            messages: [],
          });
        }
        if (url.endsWith('/support-assist/archives')) {
          const archive = {
            name: 'TSR20260102120000_ABC1234.zip',
            modified: '2026-01-02T12:00:00.000Z',
            size: 22,
          };
          return Response.json(++archiveRequests <= 2 ? [] : [archive]);
        }
        return original(input, init);
      };
    }, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await expect(page.getByText(/Starting a collection will automatically accept/)).toBeVisible();
    await expect(page.getByText('No archives found for this node.')).toBeVisible();
    await page.getByRole('button', { name: 'Collect bundle' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Start collection' }).click();
    await expect(page.getByText('Accepted', { exact: true })).toBeVisible();
    await expect(page.getByText(/Collection job completed. Checking every 10 seconds/)).toBeVisible();
    await expect(page.getByText('Collection job completed. The new archive is listed below.')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('cell', { name: 'TSR20260102120000_ABC1234.zip' })).toBeVisible();
  });

  test('shows unaccepted EULA and refreshes status without accepting it', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.evaluate((uuid) => window.__mockBackend!.fixtures.supportAssistEula.set(uuid, false), uuid);
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    await expect(page.getByText(/Not accepted\./)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeDisabled();
    await page.evaluate((uuid) => window.__mockBackend!.fixtures.supportAssistEula.set(uuid, true), uuid);
    await page.getByRole('button', { name: 'Refresh EULA status' }).click();
    await expect(page.getByText('Accepted', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
  });

  test('requires confirmation to accept EULA and refreshes status before enabling collection', async ({
    page,
  }) => {
    await signIn(page);
    await chooseProject(page);
    const uuid = await idracNodeUuid(page);
    await page.evaluate((uuid) => window.__mockBackend!.fixtures.supportAssistEula.set(uuid, false), uuid);
    await openNodeMatching(page, uuid);
    await page.getByRole('link', { name: 'SupportAssist', exact: true }).click();
    const accept = page.getByRole('button', { name: 'Accept EULA', exact: true });
    await accept.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(new RegExp(uuid))).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await page.evaluate((uuid) => window.__mockBackend!.supportAssistEula(uuid).accepted, uuid)).toBe(
      false,
    );
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeDisabled();
    await page.evaluate(() => {
      const original = window.fetch;
      let deny = true;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (deny && url.endsWith('/support-assist/eula') && init?.method === 'POST') {
          deny = false;
          return Promise.resolve(
            Response.json(
              {
                error: {
                  code: 'forbidden',
                  message: 'Request rejected: missing or stale CSRF token. Reload the page.',
                },
              },
              { status: 403 },
            ),
          );
        }
        return original(input, init);
      };
    });
    await accept.click();
    await dialog.getByRole('button', { name: 'Accept EULA for this node', exact: true }).click();
    await expect(page.getByText('Could not accept the EULA', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Request rejected: missing or stale CSRF token. Reload the page.'),
    ).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collect bundle', includeHidden: true })).toBeDisabled();
    expect(await page.evaluate((uuid) => window.__mockBackend!.supportAssistEula(uuid).accepted, uuid)).toBe(
      false,
    );
    await dialog.getByRole('button', { name: 'Accept EULA for this node', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText('Accepted', { exact: true })).toBeVisible();
    await expect(accept).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeEnabled();
    await expect(page).not.toHaveURL(/task_monitor=/);
    await expect(page.getByText('Collection job', { exact: true })).toHaveCount(0);
  });

  test('surfaces an unknown job and rejects an invalid monitor', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await page.goto(`/nodes/lab-1/${await idracNodeUuid(page)}/support-assist`);
    const input = page.getByRole('textbox', { name: 'Resume a job' });
    await input.fill('https://other.example.com/job');
    await expect(page.getByRole('button', { name: 'Poll job', exact: true })).toBeDisabled();
    await input.fill('/redfish/v1/TaskService/Tasks/unknown');
    await page.getByRole('button', { name: 'Poll job', exact: true }).click();
    await expect(page.getByText('Could not poll collection job')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collect bundle' })).toBeDisabled();
  });

  test('hides the tab for hardware whose driver cannot collect one', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);

    const uuid = await page.evaluate(() => {
      const backend = window.__mockBackend!;
      const current = backend.getSession().scope!.projectId;
      const node = backend.fixtures.nodes.find(
        (candidate) => candidate.owner === current && candidate.driver !== 'idrac',
      );
      if (!node) throw new Error('no non-idrac node in the scoped project');
      return node.uuid;
    });

    await page.goto(`/nodes/lab-1/${uuid}`);
    await expect(page.getByRole('link', { name: 'Runbooks' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'SupportAssist' })).toHaveCount(0);

    // The route still explains itself, so a shared link is not a dead end.
    await page.goto(`/nodes/lab-1/${uuid}/support-assist`);
    await expect(page.getByText(/cannot collect a SupportAssist bundle/)).toBeVisible();
  });
});

test.describe('health and logs', () => {
  /** A node whose driver can report structured health (anything but plain IPMI). */
  async function redfishNodeUuid(page: Page): Promise<string> {
    return page.evaluate(() => {
      const backend = window.__mockBackend!;
      const current = backend.getSession().scope!.projectId;
      const node = backend.fixtures.nodes.find(
        (candidate) => candidate.owner === current && candidate.driver !== 'ipmi',
      );
      if (!node) throw new Error('no redfish-capable node in the scoped project');
      return node.uuid;
    });
  }

  test('shows the BMC rollup, sensors and the event log', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await page.goto(`/nodes/lab-1/${await redfishNodeUuid(page)}/health`);

    await expect(page.getByRole('heading', { name: /Overall/ })).toBeVisible();
    // Cached BMC data has to say when it was read.
    await expect(page.getByText(/read .* ago|never read/)).toBeVisible();

    await expect(page.getByRole('heading', { name: 'Sensors' })).toBeVisible();
    // Named sensors rather than the group label: "Temperature" also appears in the
    // event log messages below.
    await expect(page.getByText('Inlet Temp', { exact: true })).toBeVisible();
    await expect(page.getByText('System Power', { exact: true })).toBeVisible();

    await expect(page.getByRole('heading', { name: 'BMC event log' })).toBeVisible();
    await page.getByRole('button', { name: 'Critical' }).click();
    await expect(page.getByText(/No entries match|Critical/).first()).toBeVisible();
  });

  test('says so plainly when the driver cannot report health', async ({ page }) => {
    await signIn(page);
    // Plain IPMI hardware lives in netdev, not in the Dell fleet.
    await chooseProject(page, 'netdev');

    const uuid = await page.evaluate(() => {
      const backend = window.__mockBackend!;
      const current = backend.getSession().scope!.projectId;
      const node = backend.fixtures.nodes.find(
        (candidate) => candidate.owner === current && candidate.driver === 'ipmi',
      );
      return node?.uuid ?? null;
    });
    test.skip(uuid === null, 'fixture set has no ipmi node in this project');

    await page.goto(`/nodes/lab-1/${uuid}/health`);
    await expect(page.getByText(/cannot report structured health/)).toBeVisible();
  });

  test('shows Ironic history newest first and filters it', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await page.goto(`/nodes/lab-1/${await redfishNodeUuid(page)}/logs`);

    await expect(page.getByText(/of \d+ events/)).toBeVisible();

    await page.getByRole('button', { name: 'ERROR', exact: true }).click();
    const badges = page.getByText('ERROR', { exact: true });
    await expect(badges.first()).toBeVisible();

    await page.getByLabel('Search events').fill('zzz-no-such-event');
    await expect(page.getByText('No matching events')).toBeVisible();
  });

  test('opens an IPA log and filters its lines', async ({ page }) => {
    await signIn(page);
    await chooseProject(page);
    await page.goto(`/nodes/lab-1/${await redfishNodeUuid(page)}/logs`);

    await page.getByRole('button', { name: /IPA logs/ }).click();
    await expect(page.getByText(/ironic_python_agent/).first()).toBeVisible();

    await page.getByLabel('Filter log lines').fill('block device');
    await expect(page.getByText(/of \d+ lines/)).toBeVisible();
    await expect(page.getByText(/Discovered block device/).first()).toBeVisible();
  });
});
