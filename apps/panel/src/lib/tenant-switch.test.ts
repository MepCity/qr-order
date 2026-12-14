import { describe, expect, it } from 'vitest';
import { pathAfterTenantSwitch, tenantContentKey } from './tenant-switch';

describe('tenant switch helpers', () => {
  it('leaves list pages in place and moves detail pages to their list', () => {
    expect(pathAfterTenantSwitch('/')).toBe('/');
    expect(pathAfterTenantSwitch('/menu/menuler')).toBe('/menu/menuler');
    expect(pathAfterTenantSwitch('/yapi')).toBe('/yapi');
    expect(pathAfterTenantSwitch('/yapi/nokta/1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b')).toBe('/yapi');
  });

  it('gives every tenant (and no tenant) a distinct content key', () => {
    expect(tenantContentKey('a')).not.toBe(tenantContentKey('b'));
    expect(tenantContentKey(null)).toBe(tenantContentKey(undefined));
    expect(tenantContentKey(null)).not.toBe(tenantContentKey('a'));
  });
});
