import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const require = createRequire(import.meta.url);
const { resolveSiteMemory } = require(resolve(__dirname, '../background.js'));

describe('resolveSiteMemory', () => {
  it('resolves all entries when all profileKeys exist in the profile', () => {
    const siteMemory = {
      first_name: 'firstName',
      email: 'email',
    };
    const profile = {
      firstName: 'Jane',
      email: 'jane@example.com',
    };
    const result = resolveSiteMemory(siteMemory, profile);
    expect(result).toEqual({
      first_name: 'Jane',
      email: 'jane@example.com',
    });
  });

  it('excludes entries where profileKey does not exist in the profile', () => {
    const siteMemory = {
      first_name: 'firstName',
      phone: 'phone',
    };
    const profile = {
      firstName: 'Jane',
    };
    const result = resolveSiteMemory(siteMemory, profile);
    expect(result).toEqual({
      first_name: 'Jane',
    });
    expect(result).not.toHaveProperty('phone');
  });

  it('excludes entries where profileKey exists but value is undefined', () => {
    const siteMemory = {
      first_name: 'firstName',
      city: 'city',
    };
    const profile = {
      firstName: 'Jane',
      city: undefined,
    };
    const result = resolveSiteMemory(siteMemory, profile);
    expect(result).toEqual({
      first_name: 'Jane',
    });
  });

  it('returns empty object when siteMemory is empty', () => {
    const result = resolveSiteMemory({}, { firstName: 'Jane' });
    expect(result).toEqual({});
  });

  it('returns empty object when profile is empty', () => {
    const siteMemory = { first_name: 'firstName', email: 'email' };
    const result = resolveSiteMemory(siteMemory, {});
    expect(result).toEqual({});
  });

  it('includes entries with falsy but defined values (empty string, null, 0)', () => {
    const siteMemory = {
      field_a: 'emptyStr',
      field_b: 'nullVal',
      field_c: 'zeroVal',
    };
    const profile = {
      emptyStr: '',
      nullVal: null,
      zeroVal: 0,
    };
    const result = resolveSiteMemory(siteMemory, profile);
    expect(result).toEqual({
      field_a: '',
      field_b: null,
      field_c: 0,
    });
  });

  it('reflects current profile values, not stale cached values (Req 5.7)', () => {
    const siteMemory = { email: 'email' };
    const oldProfile = { email: 'old@example.com' };
    const newProfile = { email: 'new@example.com' };

    const resultOld = resolveSiteMemory(siteMemory, oldProfile);
    const resultNew = resolveSiteMemory(siteMemory, newProfile);

    expect(resultOld).toEqual({ email: 'old@example.com' });
    expect(resultNew).toEqual({ email: 'new@example.com' });
  });
});
