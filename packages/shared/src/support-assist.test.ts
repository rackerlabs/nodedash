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
import { SUPPORT_ASSIST_METHODS, supportsSupportAssistEulaAcceptance } from './support-assist.ts';

describe('supportsSupportAssistEulaAcceptance', () => {
  it('requires POST on the acceptance method', () => {
    expect(
      supportsSupportAssistEulaAcceptance({
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['GET', 'POST'] },
      }),
    ).toBe(true);
    expect(
      supportsSupportAssistEulaAcceptance({
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['GET'] },
      }),
    ).toBe(false);
    expect(
      supportsSupportAssistEulaAcceptance({
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: [] },
        [SUPPORT_ASSIST_METHODS.collect]: { http_methods: ['POST'] },
      }),
    ).toBe(false);
  });

  it('does not offer acceptance when the method or discovery data is missing', () => {
    expect(supportsSupportAssistEulaAcceptance({})).toBe(false);
    expect(supportsSupportAssistEulaAcceptance(null)).toBe(false);
    expect(supportsSupportAssistEulaAcceptance(undefined)).toBe(false);
  });
});
