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
import {
  SUPPORT_ASSIST_METHODS,
  SupportAssistJobSchema,
  SupportAssistStartSchema,
  supportAssistTaskPath,
  supportsSupportAssist,
  supportsSupportAssistEulaAcceptance,
} from './support-assist.ts';

describe('supportsSupportAssistEulaAcceptance', () => {
  it('requires POST on the acceptance method', () => {
    expect(
      supportsSupportAssistEulaAcceptance('idrac', {
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['GET', 'POST'] },
      }),
    ).toBe(true);
    expect(
      supportsSupportAssistEulaAcceptance('idrac', {
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['GET'] },
      }),
    ).toBe(false);
    expect(
      supportsSupportAssistEulaAcceptance('idrac', {
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: [] },
        [SUPPORT_ASSIST_METHODS.collect]: { http_methods: ['POST'] },
      }),
    ).toBe(false);
  });

  it('does not offer acceptance when the method or discovery data is missing', () => {
    expect(supportsSupportAssistEulaAcceptance('idrac', {})).toBe(false);
    expect(supportsSupportAssistEulaAcceptance('idrac', null)).toBe(false);
    expect(supportsSupportAssistEulaAcceptance('idrac', undefined)).toBe(false);
  });
});

describe('supportsSupportAssist', () => {
  const methods = {
    [SUPPORT_ASSIST_METHODS.eula]: { http_methods: ['GET'] },
    [SUPPORT_ASSIST_METHODS.collect]: { http_methods: ['POST'] },
    [SUPPORT_ASSIST_METHODS.job]: { http_methods: ['GET'] },
    [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['POST'] },
  };

  it('is offered only on idrac nodes, even when another driver advertises the methods', () => {
    expect(supportsSupportAssist('idrac', methods)).toBe(true);
    expect(supportsSupportAssist('redfish', methods)).toBe(false);
    expect(supportsSupportAssist(undefined, methods)).toBe(false);
    expect(supportsSupportAssistEulaAcceptance('redfish', methods)).toBe(false);
  });
});

describe('SupportAssist start handle', () => {
  it('accepts whatever handle Ironic returns', () => {
    for (const task_monitor of [
      'https://192.0.2.10/redfish/v1/TaskService/TaskMonitors/JID_1',
      '/redfish/v1/Managers/iDRAC.Embedded.1/Jobs/JID_1',
    ]) {
      expect(SupportAssistStartSchema.parse({ task_monitor }).task_monitor).toBe(task_monitor);
    }
    expect(SupportAssistStartSchema.parse({}).task_monitor).toBe('');
    expect(SupportAssistStartSchema.parse(null).task_monitor).toBe('');
  });

  it('reduces an absolute monitor URL to its path', () => {
    expect(supportAssistTaskPath(' https://192.0.2.10/redfish/v1/TaskService/TaskMonitors/JID_1 ')).toBe(
      '/redfish/v1/TaskService/TaskMonitors/JID_1',
    );
    expect(supportAssistTaskPath('/redfish/v1/TaskService/Tasks/JID_1')).toBe(
      '/redfish/v1/TaskService/Tasks/JID_1',
    );
  });
});

describe('SupportAssist job status', () => {
  it('does not reject a poll result because of the echoed handle format', () => {
    const job = {
      task_monitor: 'https://192.0.2.10/redfish/v1/TaskService/TaskMonitors/JID_1',
      is_processing: true,
      task_state: 'Running',
      task_status: 'OK',
      percent_complete: 10,
      job_state: 'Running',
      messages: [],
    };
    expect(SupportAssistJobSchema.parse(job).is_processing).toBe(true);
  });
});
