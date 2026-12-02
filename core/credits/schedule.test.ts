import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreditSchedule } from './schedule.js';
import { buildMockSnapshot } from '../providers/mock.js';
import { parseCreditsConfig } from './config.js';
afterEach(()=>vi.restoreAllMocks());
describe('WorkBuddy polling schedule',()=>{
  it.each([18000,86400] as const)('runs only when the %s second interval is due', interval=>{
    let now=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>now);
    const schedule=new CreditSchedule();const config={refreshIntervals:{workbuddy:interval}};
    expect(schedule.due('workbuddy',config)).toBe(true);schedule.record('workbuddy');
    now+=interval*1000-1;expect(schedule.due('workbuddy',config)).toBe(false);
    now++;expect(schedule.due('workbuddy',config)).toBe(true);
  });
  it('seeds restart timing from the original reading',()=>{
    const start=Date.now();let now=start;vi.spyOn(Date,'now').mockImplementation(()=>now);
    const schedule=new CreditSchedule([{...buildMockSnapshot('workbuddy','normal'),fetchedAt:new Date(start).toISOString(),refreshIntervalSec:18000}]);
    expect(schedule.due('workbuddy')).toBe(false);now+=3*86400*1000;
    expect(schedule.due('workbuddy')).toBe(true);schedule.record('workbuddy');expect(schedule.due('workbuddy')).toBe(false);
  });
  it('ignores the retired provider when reading legacy settings',()=>{
    expect(parseCreditsConfig({qoder:{server:'old'},refreshIntervals:{workbuddy:18000,qoder:86400}}))
      .toEqual({refreshIntervals:{workbuddy:18000}});
  });
});
