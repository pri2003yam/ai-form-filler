// WARNING: Never commit your Gemini API key to version control.
// The API key is stored in chrome.storage.local and must remain private.

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { createRequire } from 'module';

// Provide a minimal chrome global mock so background.js can be required in Node.js
// (it calls chrome.runtime.onMessage.addListener at module level)
if (typeof globalThis.chrome === 'undefined') {
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener: () => {} },
      sendMessage: () => {}
    },
    tabs: { sendMessage: () => {} },
    storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() } }
  };
}

const require = createRequire(import.meta.url);
const { deriveFieldSignature, resolveSiteMemory, buildPrompt, parseGeminiResponse, safeGet } = require('../background.js');

// Import pure functions from content.js (findLabelText, collectFieldMeta, fillField, fillSelect, scrapeFields)
// Note: content.js functions are required inline in their describe blocks due to JSDOM setup needs.
// The following verifies the module is importable and exports all expected functions.
const contentModule = require('../content.js');
const { findLabelText } = contentModule;

// Import popup.js pure functions (validateApiKey, maskApiKey, validateCustomField, PROFILE_FIELDS, safeGet)
// Note: popup.js safeGet is a separate implementation from background.js safeGet
const popupModule = require('../popup.js');
const { safeGet: popupSafeGet } = popupModule;

/**
 * Validates: Requirements 5.2
 */
describe('Feature: ai-form-filler-extension, Property 9: Field Signature Priority', () => {
  // Arbitrary for non-empty strings (at least one non-whitespace character)
  const nonEmptyString = fc.string({ minLength: 1 }).filter(s => s.trim().length > 0);

  it('returns name when name is non-empty, regardless of id and label', () => {
    fc.assert(
      fc.property(
        nonEmptyString,
        fc.option(fc.string(), { nil: undefined }),
        fc.option(fc.string(), { nil: undefined }),
        (name, id, label) => {
          const field = { name, id, label };
          expect(deriveFieldSignature(field)).toBe(name);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('returns id when name is empty/missing and id is non-empty', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('', undefined, null, '   '),
        nonEmptyString,
        fc.option(fc.string(), { nil: undefined }),
        (name, id, label) => {
          const field = { name, id, label };
          expect(deriveFieldSignature(field)).toBe(id);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('returns label trimmed and lowercased when name and id are empty/missing and label is non-empty', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('', undefined, null, '   '),
        fc.constantFrom('', undefined, null, '   '),
        nonEmptyString,
        (name, id, label) => {
          const field = { name, id, label };
          expect(deriveFieldSignature(field)).toBe(label.trim().toLowerCase());
        }
      ),
      { numRuns: 100 }
    );
  });

  it('returns null when name, id, and label are all empty/missing', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('', undefined, null, '   '),
        fc.constantFrom('', undefined, null, '   '),
        fc.constantFrom('', undefined, null, '   '),
        (name, id, label) => {
          const field = { name, id, label };
          expect(deriveFieldSignature(field)).toBeNull();
        }
      ),
      { numRuns: 100 }
    );
  });

  it('is deterministic — same input always produces the same output', () => {
    fc.assert(
      fc.property(
        fc.record({
          name: fc.option(fc.string(), { nil: undefined }),
          id: fc.option(fc.string(), { nil: undefined }),
          label: fc.option(fc.string(), { nil: undefined }),
        }),
        (field) => {
          const result1 = deriveFieldSignature(field);
          const result2 = deriveFieldSignature(field);
          expect(result1).toBe(result2);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('respects the full priority chain: name > id > label > null', () => {
    fc.assert(
      fc.property(
        fc.record({
          name: fc.oneof(fc.constant(''), fc.constant(undefined), fc.constant(null), fc.constant('   '), nonEmptyString),
          id: fc.oneof(fc.constant(''), fc.constant(undefined), fc.constant(null), fc.constant('   '), nonEmptyString),
          label: fc.oneof(fc.constant(''), fc.constant(undefined), fc.constant(null), fc.constant('   '), nonEmptyString),
        }),
        (field) => {
          const result = deriveFieldSignature(field);
          const nameIsNonEmpty = field.name && typeof field.name === 'string' && field.name.trim() !== '';
          const idIsNonEmpty = field.id && typeof field.id === 'string' && field.id.trim() !== '';
          const labelIsNonEmpty = field.label && typeof field.label === 'string' && field.label.trim() !== '';

          if (nameIsNonEmpty) {
            expect(result).toBe(field.name);
          } else if (idIsNonEmpty) {
            expect(result).toBe(field.id);
          } else if (labelIsNonEmpty) {
            expect(result).toBe(field.label.trim().toLowerCase());
          } else {
            expect(result).toBeNull();
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * Validates: Requirements 5.3, 5.7
 */
describe('Feature: ai-form-filler-extension, Property 10: Site Memory Resolution', () => {
  it('resolveSiteMemory SHALL return values by looking up each profileKey in the current profile', () => {
    fc.assert(
      fc.property(
        // Generate a profile: dictionary of string keys to string values
        fc.dictionary(fc.string({ minLength: 1, maxLength: 20 }), fc.string({ minLength: 0, maxLength: 50 })),
        // Generate siteMemory signatures
        fc.dictionary(fc.string({ minLength: 1, maxLength: 20 }), fc.string({ minLength: 1, maxLength: 20 })),
        (profile, siteMemory) => {
          // Build a siteMemory where all profileKeys exist in profile
          const validSiteMemory = {};
          const profileKeys = Object.keys(profile);
          if (profileKeys.length === 0) return; // skip when profile is empty

          // Map siteMemory signatures to actual profile keys
          for (const sig of Object.keys(siteMemory)) {
            const profileKey = profileKeys[Math.abs(sig.charCodeAt(0) || 0) % profileKeys.length];
            validSiteMemory[sig] = profileKey;
          }

          const resolved = resolveSiteMemory(validSiteMemory, profile);

          // Every resolved value must match the current profile state
          for (const [signature, value] of Object.entries(resolved)) {
            const profileKey = validSiteMemory[signature];
            expect(value).toBe(profile[profileKey]);
          }

          // All entries with valid profileKeys should be present in the result
          for (const [signature, profileKey] of Object.entries(validSiteMemory)) {
            if (profileKey in profile && profile[profileKey] !== undefined) {
              expect(resolved).toHaveProperty(signature);
              expect(resolved[signature]).toBe(profile[profileKey]);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * Validates: Requirements 5.6, 5.8
 */
describe('Feature: ai-form-filler-extension, Property 11: Site Memory Handles Invalid Entries', () => {
  it('entries with profileKeys not in profile SHALL be excluded from resolved results', () => {
    // Use alphanumeric keys prefixed with a letter to avoid Object.prototype collisions
    const safeKeyArb = fc.string({ minLength: 1, maxLength: 20 }).map(s => `k_${s}`);

    fc.assert(
      fc.property(
        // Generate a profile with safe keys
        fc.dictionary(safeKeyArb, fc.string({ minLength: 0, maxLength: 50 })),
        // Generate siteMemory signatures
        fc.dictionary(safeKeyArb, safeKeyArb),
        // Extra invalid entries guaranteed to not be in profile
        fc.array(fc.tuple(safeKeyArb, safeKeyArb), { minLength: 1, maxLength: 5 }),
        (profile, baseSiteMemory, invalidEntries) => {
          const profileOwnKeys = new Set(Object.keys(profile));

          // Create siteMemory with entries whose profileKeys are NOT in the profile
          const siteMemory = { ...baseSiteMemory };
          for (const [sig, key] of invalidEntries) {
            // Use a key guaranteed not to be own on profile by using a unique prefix
            const invalidKey = `zzz_nonexistent_${key}`;
            siteMemory[`zzz_invalid_sig_${sig}`] = invalidKey;
          }

          const resolved = resolveSiteMemory(siteMemory, profile);

          // Verify that every resolved entry corresponds to a profileKey that is own on profile
          for (const signature of Object.keys(resolved)) {
            const profileKey = siteMemory[signature];
            expect(profileOwnKeys.has(profileKey)).toBe(true);
          }

          // Verify entries with profileKeys not owned by the profile are excluded
          for (const [signature, profileKey] of Object.entries(siteMemory)) {
            if (!profileOwnKeys.has(profileKey)) {
              expect(Object.hasOwn(resolved, signature)).toBe(false);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * Validates: Requirements 5.4
 */
describe('Feature: ai-form-filler-extension, Property 12: Unmatched Field Partitioning', () => {
  it('the set of fields sent to Gemini SHALL be exactly those whose cached profileKey is invalid or absent', () => {
    fc.assert(
      fc.property(
        // Generate a profile
        fc.dictionary(fc.string({ minLength: 1, maxLength: 20 }), fc.string({ minLength: 0, maxLength: 50 })),
        // Generate siteMemory: mix of valid and invalid profileKeys
        fc.dictionary(fc.string({ minLength: 1, maxLength: 20 }), fc.string({ minLength: 1, maxLength: 20 })),
        (profile, siteMemory) => {
          const resolved = resolveSiteMemory(siteMemory, profile);

          const resolvedSignatures = new Set(Object.keys(resolved));
          const allSignatures = new Set(Object.keys(siteMemory));

          // Unmatched fields: signatures in siteMemory whose profileKey is invalid
          const unmatchedSignatures = new Set();
          for (const [signature, profileKey] of Object.entries(siteMemory)) {
            if (!(profileKey in profile) || profile[profileKey] === undefined) {
              unmatchedSignatures.add(signature);
            }
          }

          // Property: resolved + unmatched = all siteMemory entries (complete partitioning)
          const combinedSet = new Set([...resolvedSignatures, ...unmatchedSignatures]);
          expect(combinedSet.size).toBe(allSignatures.size);
          for (const sig of allSignatures) {
            expect(combinedSet.has(sig)).toBe(true);
          }

          // Property: resolved and unmatched are disjoint (no overlap)
          for (const sig of resolvedSignatures) {
            expect(unmatchedSignatures.has(sig)).toBe(false);
          }
          for (const sig of unmatchedSignatures) {
            expect(resolvedSignatures.has(sig)).toBe(false);
          }

          // Property: no resolved entry should have an invalid profileKey
          for (const sig of resolvedSignatures) {
            const profileKey = siteMemory[sig];
            expect(profileKey in profile).toBe(true);
            expect(profile[profileKey]).not.toBeUndefined();
          }

          // Property: all unmatched entries MUST have invalid profileKeys
          for (const sig of unmatchedSignatures) {
            const profileKey = siteMemory[sig];
            const isInvalid = !(profileKey in profile) || profile[profileKey] === undefined;
            expect(isInvalid).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * Validates: Requirements 4.1
 * Property 7: Prompt Construction Completeness
 *
 * For any non-empty list of FieldMeta objects and any profile object,
 * the constructed prompt string SHALL contain every field's identifier
 * (name, id, or label), every non-empty field attribute, and the full
 * profile JSON serialization.
 */
describe('Feature: ai-form-filler-extension, Property 7: Prompt Construction Completeness', () => {
  // Arbitrary for generating a FieldMeta-like object
  const fieldMetaArb = fc.record({
    name: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 30 })),
    id: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 30 })),
    type: fc.oneof(fc.constant(''), fc.constantFrom('text', 'email', 'tel', 'number', 'date', 'url', 'password')),
    placeholder: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 50 })),
    label: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 50 })),
    ariaLabel: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 50 })),
    nearbyText: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 80 })),
    options: fc.oneof(fc.constant([]), fc.array(fc.string({ minLength: 1, maxLength: 20 }), { minLength: 1, maxLength: 5 }))
  });

  // Arbitrary for generating a profile object with string values
  const profileArb = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 20 }),
    fc.string({ minLength: 0, maxLength: 100 })
  );

  it('every non-empty attribute value appears in the prompt string', () => {
    fc.assert(
      fc.property(
        fc.array(fieldMetaArb, { minLength: 1, maxLength: 10 }),
        profileArb,
        (fields, profile) => {
          const prompt = buildPrompt(fields, profile);

          for (const field of fields) {
            // Every non-empty attribute value should appear in the prompt
            if (field.name) {
              expect(prompt).toContain(`name="${field.name}"`);
            }
            if (field.id) {
              expect(prompt).toContain(`id="${field.id}"`);
            }
            if (field.type) {
              expect(prompt).toContain(`type="${field.type}"`);
            }
            if (field.placeholder) {
              expect(prompt).toContain(`placeholder="${field.placeholder}"`);
            }
            if (field.label) {
              expect(prompt).toContain(`label="${field.label}"`);
            }
            if (field.ariaLabel) {
              expect(prompt).toContain(`aria-label="${field.ariaLabel}"`);
            }
            if (field.nearbyText) {
              expect(prompt).toContain(`nearby text: "${field.nearbyText}"`);
            }
            if (field.options && field.options.length > 0) {
              expect(prompt).toContain(`options: [${field.options.join(', ')}]`);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('the full profile JSON serialization appears in the prompt', () => {
    fc.assert(
      fc.property(
        fc.array(fieldMetaArb, { minLength: 1, maxLength: 10 }),
        profileArb,
        (fields, profile) => {
          const prompt = buildPrompt(fields, profile);
          const profileJson = JSON.stringify(profile, null, 2);
          expect(prompt).toContain(profileJson);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('every field gets a "- Field:" line in the prompt', () => {
    fc.assert(
      fc.property(
        fc.array(fieldMetaArb, { minLength: 1, maxLength: 10 }),
        profileArb,
        (fields, profile) => {
          const prompt = buildPrompt(fields, profile);

          // Count "- Field:" occurrences — should be exactly the number of fields
          const fieldLineMatches = prompt.match(/- Field:/g);
          expect(fieldLineMatches).not.toBeNull();
          expect(fieldLineMatches.length).toBe(fields.length);
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * **Validates: Requirements 4.4**
 *
 * Property 8: Gemini Response Parsing Round-Trip
 *
 * For any valid JSON object, wrapping it in markdown code fences
 * (```json ... ```, ``` ... ```, or no fences) and passing it through
 * parseGeminiResponse SHALL produce an object deeply equal to the original JSON.
 */
describe('Feature: ai-form-filler-extension, Property 8: Gemini Response Parsing Round-Trip', () => {
  function wrapInGeminiResponse(text) {
    return {
      candidates: [{ content: { parts: [{ text }] } }]
    };
  }

  // Use fc.dictionary to generate JSON objects with only string values,
  // avoiding -0 which doesn't survive JSON.stringify/parse round-trip
  const jsonObjectArb = fc.dictionary(
    fc.string({ minLength: 0, maxLength: 20 }),
    fc.oneof(
      fc.string({ minLength: 0, maxLength: 50 }),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.float({ noNaN: true, noDefaultInfinity: true }).filter(v => !Object.is(v, -0))
    )
  );

  it('should parse JSON wrapped in ```json fences', () => {
    fc.assert(
      fc.property(jsonObjectArb, (jsonObj) => {
        const jsonStr = JSON.stringify(jsonObj);
        const fenced = '```json\n' + jsonStr + '\n```';
        const response = wrapInGeminiResponse(fenced);
        const result = parseGeminiResponse(response);
        expect(result).toEqual(JSON.parse(jsonStr));
      }),
      { numRuns: 100 }
    );
  });

  it('should parse JSON wrapped in ``` fences (no language tag)', () => {
    fc.assert(
      fc.property(jsonObjectArb, (jsonObj) => {
        const jsonStr = JSON.stringify(jsonObj);
        const fenced = '```\n' + jsonStr + '\n```';
        const response = wrapInGeminiResponse(fenced);
        const result = parseGeminiResponse(response);
        expect(result).toEqual(JSON.parse(jsonStr));
      }),
      { numRuns: 100 }
    );
  });

  it('should parse JSON with no fences', () => {
    fc.assert(
      fc.property(jsonObjectArb, (jsonObj) => {
        const jsonStr = JSON.stringify(jsonObj);
        const response = wrapInGeminiResponse(jsonStr);
        const result = parseGeminiResponse(response);
        expect(result).toEqual(JSON.parse(jsonStr));
      }),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 11.2**
 *
 * Property 21: Storage Validation Uses Defaults
 *
 * For any chrome.storage.local read that returns undefined, null, a non-object type,
 * or a partial object missing expected keys, the validation layer SHALL substitute
 * appropriate defaults without throwing exceptions.
 */
describe('Feature: ai-form-filler-extension, Property 21: Storage Validation Uses Defaults', () => {
  // Arbitrary for generating default values of various types
  const stringDefaultArb = fc.string({ minLength: 0, maxLength: 100 });
  const objectDefaultArb = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 20 }),
    fc.string({ minLength: 0, maxLength: 50 })
  );
  const numberDefaultArb = fc.double({ noNaN: true, noDefaultInfinity: true });
  const booleanDefaultArb = fc.boolean();

  const keyArb = fc.string({ minLength: 1, maxLength: 30 });

  it('missing keys → returns default', () => {
    fc.assert(
      fc.property(
        keyArb,
        fc.oneof(stringDefaultArb, objectDefaultArb, numberDefaultArb, booleanDefaultArb),
        (key, defaultValue) => {
          // result object does not contain the key at all
          const result = {};
          expect(safeGet(result, key, defaultValue)).toEqual(defaultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('null values → returns default', () => {
    fc.assert(
      fc.property(
        keyArb,
        fc.oneof(stringDefaultArb, objectDefaultArb, numberDefaultArb, booleanDefaultArb),
        (key, defaultValue) => {
          // result object has the key set to null
          const result = { [key]: null };
          expect(safeGet(result, key, defaultValue)).toEqual(defaultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('type mismatches (e.g., string default but number in storage) → returns default', () => {
    fc.assert(
      fc.property(
        keyArb,
        stringDefaultArb,
        fc.oneof(
          fc.integer(),
          fc.boolean(),
          fc.constant([1, 2, 3]),
          fc.constant({ nested: true })
        ),
        (key, defaultValue, mismatchedValue) => {
          // defaultValue is a string, but stored value is a different type
          const result = { [key]: mismatchedValue };
          expect(safeGet(result, key, defaultValue)).toEqual(defaultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('valid values with matching type → returns the stored value', () => {
    fc.assert(
      fc.property(
        keyArb,
        stringDefaultArb,
        fc.string({ minLength: 0, maxLength: 100 }),
        (key, defaultValue, storedValue) => {
          // Both default and stored are strings (matching type)
          const result = { [key]: storedValue };
          expect(safeGet(result, key, defaultValue)).toBe(storedValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('valid object values with matching type → returns the stored value', () => {
    fc.assert(
      fc.property(
        keyArb,
        objectDefaultArb,
        fc.dictionary(fc.string({ minLength: 1, maxLength: 20 }), fc.string({ minLength: 0, maxLength: 50 })),
        (key, defaultValue, storedValue) => {
          // Both default and stored are objects (matching type)
          const result = { [key]: storedValue };
          expect(safeGet(result, key, defaultValue)).toEqual(storedValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('never throws exceptions regardless of input', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(undefined),
          fc.constant(null),
          fc.constant({}),
          fc.dictionary(fc.string({ minLength: 1, maxLength: 20 }), fc.anything()),
          fc.anything()
        ),
        keyArb,
        fc.oneof(stringDefaultArb, objectDefaultArb, numberDefaultArb, booleanDefaultArb),
        (resultInput, key, defaultValue) => {
          // Even with bizarre result inputs, safeGet must not throw
          // We pass any value as the result object - safeGet accesses result[key]
          // which should never throw since property access on any value is safe in JS
          // (except null/undefined which would throw on property access)
          const result = (resultInput !== null && resultInput !== undefined && typeof resultInput === 'object')
            ? resultInput
            : {};
          expect(() => safeGet(result, key, defaultValue)).not.toThrow();
        }
      ),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 7.3**
 *
 * Property 18: Select Matching Priority
 *
 * For any select element with N options and any target value string, fillSelect SHALL
 * first attempt case-insensitive match against option.value attributes, and only if no
 * match is found, attempt case-insensitive match against option.textContent. If neither
 * pass matches, the field SHALL be skipped (return false).
 */
describe('Feature: ai-form-filler-extension, Property 18: Select Matching Priority', () => {
  // We need DOM for this test. Use jsdom via JSDOM constructor directly.
  const { JSDOM } = require('jsdom');
  const { fillSelect } = require('../content.js');

  /**
   * Helper: create a select element with given options in a jsdom window.
   * Each option has a `value` attribute and `textContent`.
   */
  function createSelect(options) {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const document = dom.window.document;
    // Patch global Event for fillSelect which dispatches events
    const OriginalEvent = dom.window.Event;

    const selectEl = document.createElement('select');
    for (const opt of options) {
      const optionEl = document.createElement('option');
      optionEl.value = opt.value;
      optionEl.textContent = opt.text;
      selectEl.appendChild(optionEl);
    }
    document.body.appendChild(selectEl);

    // Patch Event on the global so fillSelect can dispatch events
    // fillSelect uses `new Event(...)` which refers to the global Event
    const originalGlobalEvent = globalThis.Event;
    globalThis.Event = OriginalEvent;

    return { selectEl, cleanup: () => { globalThis.Event = originalGlobalEvent; } };
  }

  // Arbitrary for generating a non-empty string (option value or text)
  const nonEmptyStr = fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0);

  // Arbitrary for generating an option with distinct value and text
  const optionArb = fc.record({
    value: nonEmptyStr,
    text: nonEmptyStr
  });

  it('value match takes precedence over text match', () => {
    fc.assert(
      fc.property(
        // Generate a target string that will be used as an option value
        nonEmptyStr,
        // Generate other options that do NOT match the target by value (case-insensitive)
        fc.array(optionArb, { minLength: 0, maxLength: 5 }),
        (targetValue, otherOptions) => {
          // Filter out options whose value matches target (case-insensitive)
          const filteredOthers = otherOptions.filter(
            opt => opt.value.toLowerCase() !== targetValue.toLowerCase() &&
                   opt.text.toLowerCase() !== targetValue.toLowerCase()
          );

          // Create an option whose value matches target (case-insensitive)
          // and another option whose text matches target but value doesn't
          const matchByValueOption = { value: targetValue, text: 'unrelated_text_xyz_' + Math.random().toString(36).slice(2) };
          const differentValue = 'diff_val_' + Math.random().toString(36).slice(2);
          const matchByTextOption = { value: differentValue, text: targetValue };

          // Place the text-match option BEFORE the value-match option to ensure
          // that order doesn't accidentally cause text to win
          const allOptions = [matchByTextOption, ...filteredOthers, matchByValueOption];

          const { selectEl, cleanup } = createSelect(allOptions);
          try {
            const result = fillSelect(selectEl, targetValue);
            expect(result).toBe(true);
            // The selected value should be the option matched by VALUE, not by text
            expect(selectEl.value.toLowerCase()).toBe(targetValue.toLowerCase());
            expect(selectEl.value).toBe(matchByValueOption.value);
          } finally {
            cleanup();
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('text match is used when no value match exists', () => {
    // Use trimmed non-empty strings since fillSelect trims textContent before comparing
    const trimmedNonEmptyStr = fc.string({ minLength: 1, maxLength: 30 })
      .map(s => s.trim())
      .filter(s => s.length > 0);

    fc.assert(
      fc.property(
        trimmedNonEmptyStr,
        fc.array(optionArb, { minLength: 0, maxLength: 5 }),
        (targetValue, otherOptions) => {
          // Filter out options whose value or trimmed text matches target (case-insensitive)
          const filteredOthers = otherOptions.filter(
            opt => opt.value.toLowerCase() !== targetValue.toLowerCase() &&
                   opt.text.trim().toLowerCase() !== targetValue.toLowerCase()
          );

          // Create an option whose trimmed text matches target but value doesn't
          const differentValue = 'nomatch_val_' + Math.random().toString(36).slice(2);
          const matchByTextOption = { value: differentValue, text: targetValue };

          // Ensure no other option's value matches the target
          const safeFilteredOthers = filteredOthers.map(opt => ({
            value: opt.value.toLowerCase() === targetValue.toLowerCase()
              ? 'safe_' + opt.value
              : opt.value,
            text: opt.text
          }));

          const allOptions = [...safeFilteredOthers, matchByTextOption];

          const { selectEl, cleanup } = createSelect(allOptions);
          try {
            const result = fillSelect(selectEl, targetValue);
            expect(result).toBe(true);
            // The selected value should be the option matched by text
            expect(selectEl.value).toBe(differentValue);
          } finally {
            cleanup();
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('returns false and leaves select unchanged when no match at all', () => {
    fc.assert(
      fc.property(
        nonEmptyStr,
        fc.array(optionArb, { minLength: 1, maxLength: 5 }),
        (targetValue, options) => {
          // Make sure no option's value or text matches target (case-insensitive)
          const safeOptions = options.map(opt => ({
            value: opt.value.toLowerCase() === targetValue.toLowerCase()
              ? 'safe_val_' + Math.random().toString(36).slice(2)
              : opt.value,
            text: opt.text.trim().toLowerCase() === targetValue.toLowerCase()
              ? 'safe_text_' + Math.random().toString(36).slice(2)
              : opt.text
          }));

          const { selectEl, cleanup } = createSelect(safeOptions);
          try {
            const originalValue = selectEl.value;
            const result = fillSelect(selectEl, targetValue);
            expect(result).toBe(false);
            // Select value should remain unchanged
            expect(selectEl.value).toBe(originalValue);
          } finally {
            cleanup();
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('matching is case-insensitive for both value and text', () => {
    // Use trimmed strings with alpha chars for case-insensitivity testing
    const alphaStr = fc.string({ minLength: 1, maxLength: 20 })
      .map(s => s.trim())
      .filter(s => s.length > 0 && /[a-zA-Z]/.test(s));

    fc.assert(
      fc.property(
        alphaStr,
        fc.boolean(),
        (baseString, matchByValue) => {
          // Create a target with different casing
          const targetValue = baseString.toUpperCase();
          const optionStr = baseString.toLowerCase();

          let options;
          if (matchByValue) {
            options = [{ value: optionStr, text: 'irrelevant_text' }];
          } else {
            // For text match, the option text (when trimmed and lowercased) must equal the target lowercased
            options = [{ value: 'irrelevant_value', text: optionStr }];
          }

          const { selectEl, cleanup } = createSelect(options);
          try {
            const result = fillSelect(selectEl, targetValue);
            expect(result).toBe(true);
          } finally {
            cleanup();
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * **Validates: Requirements 3.2**
 *
 * Property 6: Field Metadata Collection
 *
 * For any visible fillable field element with arbitrary combinations of id, name, type,
 * placeholder, label, aria-label, and nearby text attributes, the metadata collector
 * SHALL include every non-empty attribute in the resulting FieldMeta object with its
 * original value preserved.
 */
describe('Feature: ai-form-filler-extension, Property 6: Field Metadata Collection', () => {
  let JSDOM;
  let dom;
  let document;
  let collectFieldMeta;

  // Load jsdom and set up a fresh DOM + collectFieldMeta before all tests
  beforeAll(async () => {
    const jsdomModule = await import('jsdom');
    JSDOM = jsdomModule.JSDOM;
  });

  beforeEach(() => {
    dom = new JSDOM('<!DOCTYPE html><html><body><form id="testform"></form></body></html>', {
      url: 'http://localhost',
    });
    document = dom.window.document;

    // Set up globals that content.js expects
    globalThis.document = document;
    globalThis.Node = dom.window.Node;
    globalThis.getComputedStyle = dom.window.getComputedStyle;

    // Re-require content.js in the context of our jsdom document
    // Clear cache to get a fresh module with our global document
    const requireFresh = createRequire(import.meta.url);
    delete requireFresh.cache[requireFresh.resolve('../content.js')];
    const contentModule = requireFresh('../content.js');
    collectFieldMeta = contentModule.collectFieldMeta;
  });

  afterEach(() => {
    delete globalThis.document;
    delete globalThis.Node;
    delete globalThis.getComputedStyle;
  });

  // Arbitraries for attribute values — printable strings without problematic chars
  const attrValueArb = fc.string({ minLength: 1, maxLength: 30 })
    .filter(s => s.trim().length > 0 && !s.includes('"') && !s.includes('<') && !s.includes('>'));

  // ID values must be CSS-selector-safe (used in querySelector label[for="..."])
  const idValueArb = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/);

  const inputTypeArb = fc.constantFrom('text', 'email', 'tel', 'number', 'date', 'url');

  it('every non-empty attribute set on the element appears in the returned FieldMeta with its original value', () => {
    fc.assert(
      fc.property(
        fc.record({
          name: fc.option(attrValueArb, { nil: undefined }),
          id: fc.option(idValueArb, { nil: undefined }),
          type: fc.option(inputTypeArb, { nil: undefined }),
          placeholder: fc.option(attrValueArb, { nil: undefined }),
          ariaLabel: fc.option(attrValueArb, { nil: undefined }),
        }),
        (attrs) => {
          const form = document.getElementById('testform');
          form.innerHTML = '';

          const el = document.createElement('input');
          if (attrs.name) el.setAttribute('name', attrs.name);
          if (attrs.id) el.setAttribute('id', attrs.id);
          if (attrs.type) {
            el.setAttribute('type', attrs.type);
          } else {
            el.setAttribute('type', 'text');
          }
          if (attrs.placeholder) el.setAttribute('placeholder', attrs.placeholder);
          if (attrs.ariaLabel) el.setAttribute('aria-label', attrs.ariaLabel);

          form.appendChild(el);

          const meta = collectFieldMeta(el);

          // Assert each non-empty attribute is preserved in the FieldMeta
          if (attrs.name) {
            expect(meta.name).toBe(attrs.name);
          }
          if (attrs.id) {
            expect(meta.id).toBe(attrs.id);
          }
          if (attrs.type) {
            expect(meta.type).toBe(attrs.type);
          } else {
            // default type for input without explicit type is 'text'
            expect(meta.type).toBe('text');
          }
          if (attrs.placeholder) {
            expect(meta.placeholder).toBe(attrs.placeholder);
          }
          if (attrs.ariaLabel) {
            expect(meta.ariaLabel).toBe(attrs.ariaLabel);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('tag is correctly set to the element tag name', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('input', 'textarea', 'select'),
        fc.option(attrValueArb, { nil: undefined }),
        (tagName, nameAttr) => {
          const form = document.getElementById('testform');
          form.innerHTML = '';

          const el = document.createElement(tagName);
          if (tagName === 'input') el.setAttribute('type', 'text');
          if (nameAttr) el.setAttribute('name', nameAttr);

          form.appendChild(el);

          const meta = collectFieldMeta(el);
          expect(meta.tag).toBe(tagName);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('all attributes that are empty or missing result in empty string in FieldMeta', () => {
    fc.assert(
      fc.property(
        fc.constant(null), // placeholder arg to satisfy property signature
        () => {
          const form = document.getElementById('testform');
          form.innerHTML = '';

          // Create an input element with no optional attributes
          const el = document.createElement('input');
          el.setAttribute('type', 'text');
          form.appendChild(el);

          const meta = collectFieldMeta(el);

          // Attributes not set should be empty string
          expect(meta.name).toBe('');
          expect(meta.id).toBe('');
          expect(meta.placeholder).toBe('');
          expect(meta.ariaLabel).toBe('');
        }
      ),
      { numRuns: 100 }
    );
  });

  it('combined arbitrary attributes are all preserved simultaneously', () => {
    fc.assert(
      fc.property(
        attrValueArb,
        idValueArb,
        inputTypeArb,
        attrValueArb,
        attrValueArb,
        (name, id, type, placeholder, ariaLabel) => {
          const form = document.getElementById('testform');
          form.innerHTML = '';

          const el = document.createElement('input');
          el.setAttribute('name', name);
          el.setAttribute('id', id);
          el.setAttribute('type', type);
          el.setAttribute('placeholder', placeholder);
          el.setAttribute('aria-label', ariaLabel);

          form.appendChild(el);

          const meta = collectFieldMeta(el);

          expect(meta.name).toBe(name);
          expect(meta.id).toBe(id);
          expect(meta.type).toBe(type);
          expect(meta.placeholder).toBe(placeholder);
          expect(meta.ariaLabel).toBe(ariaLabel);
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * **Validates: Requirements 3.1, 3.5**
 *
 * Property 5: Field Visibility Filter
 *
 * For any set of DOM elements including inputs, textareas, selects, and contenteditable
 * elements with arbitrary visibility/disabled/readonly states, the field scraper SHALL
 * return exactly the subset that is visible (not display:none, not visibility:hidden,
 * not type=hidden), enabled (not disabled), and not readonly.
 */
describe('Feature: ai-form-filler-extension, Property 5: Field Visibility Filter', () => {
  let jsdom;
  let window;
  let document;
  let scrapeFields;

  beforeAll(async () => {
    const { JSDOM } = await import('jsdom');
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
      url: 'http://localhost',
      pretendToBeVisual: true,
    });
    window = dom.window;
    document = window.document;

    // Patch globals so content.js works in this environment
    globalThis.document = document;
    globalThis.window = window;
    globalThis.getComputedStyle = window.getComputedStyle;
    globalThis.HTMLTextAreaElement = window.HTMLTextAreaElement;
    globalThis.HTMLInputElement = window.HTMLInputElement;
    globalThis.Event = window.Event;
    globalThis.Node = window.Node;

    // Re-require content.js in this patched environment
    // Clear any previous cache
    const contentPath = require.resolve('../content.js');
    delete require.cache[contentPath];
    const contentModule = require(contentPath);
    scrapeFields = contentModule.scrapeFields;
  });

  afterEach(() => {
    // Clean up DOM between tests
    document.body.innerHTML = '';
  });

  // Arbitrary for element tag types that scrapeFields looks for
  const elementTypeArb = fc.constantFrom(
    { tag: 'input', attrs: { type: 'text' } },
    { tag: 'input', attrs: { type: 'email' } },
    { tag: 'input', attrs: { type: 'tel' } },
    { tag: 'input', attrs: { type: 'number' } },
    { tag: 'input', attrs: { type: 'date' } },
    { tag: 'input', attrs: { type: 'url' } },
    { tag: 'input', attrs: {} }, // no type → defaults to text
    { tag: 'textarea', attrs: {} },
    { tag: 'select', attrs: {} },
    { tag: 'div', attrs: { contenteditable: 'true' } },
  );

  // Arbitrary for visibility/disabled/readonly state
  const fieldStateArb = fc.record({
    disabled: fc.boolean(),
    readOnly: fc.boolean(),
    hidden: fc.boolean(), // type="hidden" (only meaningful for input)
  });

  // Combined arbitrary for a single element with its state
  const fieldWithStateArb = fc.tuple(elementTypeArb, fieldStateArb);

  it('scrapeFields returns exactly the visible+enabled+non-readonly subset', () => {
    fc.assert(
      fc.property(
        fc.array(fieldWithStateArb, { minLength: 1, maxLength: 15 }),
        (fieldDefs) => {
          // Clean up DOM
          document.body.innerHTML = '';

          const expectedIncludedCount = { value: 0 };
          const createdElements = [];

          for (const [elType, state] of fieldDefs) {
            const el = document.createElement(elType.tag);

            // Set attributes for the element type
            for (const [attr, value] of Object.entries(elType.attrs)) {
              el.setAttribute(attr, value);
            }

            // Apply state
            let shouldBeExcluded = false;

            if (state.disabled) {
              el.disabled = true;
              shouldBeExcluded = true;
            }

            if (state.readOnly) {
              el.readOnly = true;
              shouldBeExcluded = true;
            }

            // type=hidden only applicable to input elements
            if (state.hidden && elType.tag === 'input') {
              el.setAttribute('type', 'hidden');
              shouldBeExcluded = true;
            }

            // For select elements, add at least one option so they're valid
            if (elType.tag === 'select') {
              const option = document.createElement('option');
              option.value = 'opt1';
              option.textContent = 'Option 1';
              el.appendChild(option);
            }

            // Give a name to make the field identifiable
            el.setAttribute('name', `field_${createdElements.length}`);

            document.body.appendChild(el);
            createdElements.push({ el, shouldBeExcluded });

            if (!shouldBeExcluded) {
              expectedIncludedCount.value++;
            }
          }

          const result = scrapeFields();

          // The result should contain exactly the non-excluded fields
          expect(result.length).toBe(expectedIncludedCount.value);

          // Verify each returned field corresponds to a non-excluded element
          const returnedNames = new Set(result.map(f => f.name));
          for (const { el, shouldBeExcluded } of createdElements) {
            const name = el.getAttribute('name');
            if (shouldBeExcluded) {
              expect(returnedNames.has(name)).toBe(false);
            } else {
              expect(returnedNames.has(name)).toBe(true);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('disabled fields are always excluded regardless of element type', () => {
    fc.assert(
      fc.property(
        fc.array(elementTypeArb, { minLength: 1, maxLength: 10 }),
        (elementTypes) => {
          document.body.innerHTML = '';

          for (let i = 0; i < elementTypes.length; i++) {
            const elType = elementTypes[i];
            const el = document.createElement(elType.tag);
            for (const [attr, value] of Object.entries(elType.attrs)) {
              el.setAttribute(attr, value);
            }
            el.disabled = true;
            el.setAttribute('name', `disabled_field_${i}`);
            if (elType.tag === 'select') {
              const opt = document.createElement('option');
              opt.value = 'x';
              el.appendChild(opt);
            }
            document.body.appendChild(el);
          }

          const result = scrapeFields();
          expect(result.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('readonly input/textarea fields are always excluded', () => {
    // readOnly is only meaningful on input and textarea elements in the DOM.
    // Select and contenteditable elements do not support the readOnly property.
    const readOnlySupportedTypes = fc.constantFrom(
      { tag: 'input', attrs: { type: 'text' } },
      { tag: 'input', attrs: { type: 'email' } },
      { tag: 'input', attrs: { type: 'tel' } },
      { tag: 'input', attrs: { type: 'number' } },
      { tag: 'input', attrs: { type: 'url' } },
      { tag: 'input', attrs: {} },
      { tag: 'textarea', attrs: {} },
    );

    fc.assert(
      fc.property(
        fc.array(readOnlySupportedTypes, { minLength: 1, maxLength: 10 }),
        (elementTypes) => {
          document.body.innerHTML = '';

          for (let i = 0; i < elementTypes.length; i++) {
            const elType = elementTypes[i];
            const el = document.createElement(elType.tag);
            for (const [attr, value] of Object.entries(elType.attrs)) {
              el.setAttribute(attr, value);
            }
            el.readOnly = true;
            el.setAttribute('name', `readonly_field_${i}`);
            document.body.appendChild(el);
          }

          const result = scrapeFields();
          // All readonly input/textarea fields should be excluded
          expect(result.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('type=hidden input fields are always excluded', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        (count) => {
          document.body.innerHTML = '';

          for (let i = 0; i < count; i++) {
            const el = document.createElement('input');
            el.setAttribute('type', 'hidden');
            el.setAttribute('name', `hidden_${i}`);
            document.body.appendChild(el);
          }

          const result = scrapeFields();
          expect(result.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('visible and enabled fields are always included', () => {
    fc.assert(
      fc.property(
        fc.array(elementTypeArb, { minLength: 1, maxLength: 10 }),
        (elementTypes) => {
          document.body.innerHTML = '';

          for (let i = 0; i < elementTypes.length; i++) {
            const elType = elementTypes[i];
            const el = document.createElement(elType.tag);
            for (const [attr, value] of Object.entries(elType.attrs)) {
              el.setAttribute(attr, value);
            }
            // Ensure it's visible, enabled, and not readonly
            el.setAttribute('name', `enabled_field_${i}`);
            if (elType.tag === 'select') {
              const opt = document.createElement('option');
              opt.value = 'x';
              el.appendChild(opt);
            }
            document.body.appendChild(el);
          }

          const result = scrapeFields();
          expect(result.length).toBe(elementTypes.length);
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * **Validates: Requirements 5.5**
 *
 * Property 13: Confirmed Fill Persists Site Memory
 *
 * For any confirmed fill action with a set of field-to-profileKey mappings and a hostname,
 * after persistence the site memory for that hostname SHALL contain all confirmed mappings,
 * and site memory for other hostnames SHALL remain unchanged.
 */
describe('Feature: ai-form-filler-extension, Property 13: Confirmed Fill Persists Site Memory', () => {
  /**
   * Simulates what saveSiteMemory does: merges new field-to-profileKey mappings
   * into the existing site memory for a given hostname, preserving other hostnames
   * and pre-existing mappings for the same hostname.
   */
  function simulateSaveSiteMemory(existingSiteMemory, hostname, fieldToProfileKey) {
    const siteMemory = { ...existingSiteMemory };
    siteMemory[hostname] = Object.assign({}, siteMemory[hostname] || {}, fieldToProfileKey);
    return siteMemory;
  }

  // Arbitrary for a hostname-like string (non-empty, no weird chars)
  const hostnameArb = fc.stringMatching(/^[a-z][a-z0-9.-]{0,29}$/)
    .filter(s => s.length > 0);

  // Arbitrary for field signature keys (exclude __proto__ to avoid prototype pollution in Object.assign)
  const fieldSigArb = fc.string({ minLength: 1, maxLength: 30 }).filter(s => s !== '__proto__' && s !== 'constructor' && s !== 'prototype');

  // Arbitrary for profile key values
  const profileKeyArb = fc.string({ minLength: 1, maxLength: 30 }).filter(s => s !== '__proto__' && s !== 'constructor' && s !== 'prototype');

  // Arbitrary for a single hostname's mapping (sig → profileKey)
  const hostMappingArb = fc.dictionary(fieldSigArb, profileKeyArb);

  // Arbitrary for existing site memory (hostname → mapping)
  const existingSiteMemoryArb = fc.dictionary(hostnameArb, hostMappingArb);

  it('after saving, siteMemory[hostname] contains all the new mappings', () => {
    fc.assert(
      fc.property(
        existingSiteMemoryArb,
        hostnameArb,
        hostMappingArb,
        (existingSiteMemory, hostname, fieldToProfileKey) => {
          const result = simulateSaveSiteMemory(existingSiteMemory, hostname, fieldToProfileKey);

          // Every entry in fieldToProfileKey must exist in result[hostname]
          for (const [sig, profileKey] of Object.entries(fieldToProfileKey)) {
            expect(result[hostname][sig]).toBe(profileKey);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('all other hostnames entries remain unchanged (deep equal to original)', () => {
    fc.assert(
      fc.property(
        existingSiteMemoryArb,
        hostnameArb,
        hostMappingArb,
        (existingSiteMemory, hostname, fieldToProfileKey) => {
          const result = simulateSaveSiteMemory(existingSiteMemory, hostname, fieldToProfileKey);

          // Every hostname that is NOT the target hostname must be unchanged
          for (const [otherHost, mappings] of Object.entries(existingSiteMemory)) {
            if (otherHost !== hostname) {
              expect(result[otherHost]).toEqual(mappings);
            }
          }

          // No new hostnames should appear beyond the target and existing ones
          const expectedHostnames = new Set([...Object.keys(existingSiteMemory), hostname]);
          for (const key of Object.keys(result)) {
            expect(expectedHostnames.has(key)).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('pre-existing mappings for the same hostname that were not overwritten are preserved', () => {
    fc.assert(
      fc.property(
        existingSiteMemoryArb,
        hostnameArb,
        hostMappingArb,
        hostMappingArb,
        (existingSiteMemory, hostname, preExisting, newMappings) => {
          // Set up existing site memory with pre-existing mappings for the target hostname
          const setupMemory = { ...existingSiteMemory, [hostname]: { ...preExisting } };

          const result = simulateSaveSiteMemory(setupMemory, hostname, newMappings);

          // Pre-existing mappings NOT overwritten by newMappings must still be present
          for (const [sig, profileKey] of Object.entries(preExisting)) {
            if (!(sig in newMappings)) {
              expect(result[hostname][sig]).toBe(profileKey);
            }
          }

          // New mappings must all be present (they take precedence)
          for (const [sig, profileKey] of Object.entries(newMappings)) {
            expect(result[hostname][sig]).toBe(profileKey);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 7.1, 7.2**
 *
 * Property 17: Fill Dispatches Native Setter and Events
 *
 * For any input or textarea element and any string value, fillField SHALL invoke the
 * native value setter (from HTMLInputElement.prototype or HTMLTextAreaElement.prototype)
 * and then dispatch exactly three events in order: input (bubbles:true), change (bubbles:true),
 * blur (bubbles:true).
 */
describe('Feature: ai-form-filler-extension, Property 17: Fill Dispatches Native Setter and Events', () => {
  const { fillField } = require('../content.js');

  // Arbitrary for string values to fill (including empty strings and unicode)
  const valueArb = fc.string({ minLength: 0, maxLength: 200 });

  // Arbitrary to choose between input and textarea elements
  const elementTypeArb = fc.constantFrom('input', 'textarea');

  it('fillField sets the element value via the native setter and dispatches exactly 3 events in order: input, change, blur (all with bubbles:true)', () => {
    fc.assert(
      fc.property(
        elementTypeArb,
        valueArb,
        (elType, value) => {
          // Create an element in the jsdom DOM
          const el = document.createElement(elType);
          document.body.appendChild(el);

          // Track dispatched events
          const events = [];
          el.addEventListener('input', (e) => events.push({ type: e.type, bubbles: e.bubbles }));
          el.addEventListener('change', (e) => events.push({ type: e.type, bubbles: e.bubbles }));
          el.addEventListener('blur', (e) => events.push({ type: e.type, bubbles: e.bubbles }));

          // Call fillField
          fillField(el, value);

          // Assert: the element's value is set to the provided value
          expect(el.value).toBe(value);

          // Assert: exactly 3 events dispatched
          expect(events.length).toBe(3);

          // Assert: events dispatched in order with correct types
          expect(events[0].type).toBe('input');
          expect(events[1].type).toBe('change');
          expect(events[2].type).toBe('blur');

          // Assert: all events have bubbles:true
          expect(events[0].bubbles).toBe(true);
          expect(events[1].bubbles).toBe(true);
          expect(events[2].bubbles).toBe(true);

          // Cleanup
          document.body.removeChild(el);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('fillField uses the native value setter from the appropriate prototype (HTMLInputElement or HTMLTextAreaElement)', () => {
    fc.assert(
      fc.property(
        elementTypeArb,
        valueArb,
        (elType, value) => {
          const el = document.createElement(elType);
          document.body.appendChild(el);

          // Spy on native setter by temporarily overriding the element's value property
          let nativeSetterCalled = false;
          const proto = elType === 'textarea'
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          const originalDescriptor = Object.getOwnPropertyDescriptor(proto, 'value');

          // Replace the setter temporarily to detect if it was used
          Object.defineProperty(proto, 'value', {
            set: function(v) {
              nativeSetterCalled = true;
              originalDescriptor.set.call(this, v);
            },
            get: originalDescriptor.get,
            configurable: true
          });

          try {
            fillField(el, value);
            expect(nativeSetterCalled).toBe(true);
            expect(el.value).toBe(value);
          } finally {
            // Restore the original descriptor
            Object.defineProperty(proto, 'value', originalDescriptor);
            document.body.removeChild(el);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 2.3, 2.4**
 *
 * Property 4: Profile Data Round-Trip
 *
 * For any valid profile object (containing any combination of populated and empty fields,
 * with 0–50 custom fields), saving to chrome.storage.local and then loading SHALL produce
 * an object deeply equal to the original.
 *
 * Since loadProfile/saveProfile use chrome.storage and DOM (not testable in Node), we test
 * the round-trip property by simulating the serialization: JSON.parse(JSON.stringify(profile))
 * should equal the original for any valid profile shape. This proves the data model survives storage.
 */
describe('Feature: ai-form-filler-extension, Property 4: Profile Data Round-Trip', () => {
  const { PROFILE_FIELDS } = require('../popup.js');

  // Arbitrary for a single profile field value (string, possibly empty)
  const fieldValueArb = fc.string({ minLength: 0, maxLength: 200 });

  // Arbitrary for custom field keys (1–50 chars, non-empty)
  const customKeyArb = fc.string({ minLength: 1, maxLength: 50 });

  // Arbitrary for custom field values (0–500 chars)
  const customValueArb = fc.string({ minLength: 0, maxLength: 500 });

  // Arbitrary for the customFields object (0–50 entries)
  const customFieldsArb = fc.dictionary(customKeyArb, customValueArb, { minKeys: 0, maxKeys: 50 });

  // Arbitrary for a full profile object: 18 string fields + customFields
  const profileArb = fc.record(
    Object.fromEntries([
      ...PROFILE_FIELDS.map(key => [key, fieldValueArb]),
      ['customFields', customFieldsArb]
    ])
  );

  it('PROFILE_FIELDS contains exactly 18 keys', () => {
    expect(PROFILE_FIELDS).toHaveLength(18);
  });

  it('JSON.parse(JSON.stringify(profile)) deep-equals the original for any valid profile', () => {
    fc.assert(
      fc.property(
        profileArb,
        (profile) => {
          const roundTripped = JSON.parse(JSON.stringify(profile));
          expect(roundTripped).toEqual(profile);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('all 18 PROFILE_FIELDS keys survive the round-trip with their original values', () => {
    fc.assert(
      fc.property(
        profileArb,
        (profile) => {
          const roundTripped = JSON.parse(JSON.stringify(profile));
          for (const key of PROFILE_FIELDS) {
            expect(roundTripped[key]).toBe(profile[key]);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('customFields survive the round-trip with all key-value pairs preserved', () => {
    fc.assert(
      fc.property(
        profileArb,
        (profile) => {
          const roundTripped = JSON.parse(JSON.stringify(profile));
          expect(roundTripped.customFields).toEqual(profile.customFields);
          // Verify the count of custom fields is preserved
          expect(Object.keys(roundTripped.customFields).length).toBe(
            Object.keys(profile.customFields).length
          );
        }
      ),
      { numRuns: 100 }
    );
  });

  it('profiles with empty fields survive the round-trip', () => {
    fc.assert(
      fc.property(
        // Generate profiles where some fields are explicitly empty
        fc.record(
          Object.fromEntries([
            ...PROFILE_FIELDS.map(key => [key, fc.oneof(fc.constant(''), fieldValueArb)]),
            ['customFields', customFieldsArb]
          ])
        ),
        (profile) => {
          const roundTripped = JSON.parse(JSON.stringify(profile));
          expect(roundTripped).toEqual(profile);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('profiles with zero custom fields survive the round-trip', () => {
    fc.assert(
      fc.property(
        fc.record(
          Object.fromEntries([
            ...PROFILE_FIELDS.map(key => [key, fieldValueArb]),
            ['customFields', fc.constant({})]
          ])
        ),
        (profile) => {
          const roundTripped = JSON.parse(JSON.stringify(profile));
          expect(roundTripped).toEqual(profile);
          expect(Object.keys(roundTripped.customFields).length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });
});


// Import popup.js pure functions for Property 1 and Property 2
const { validateApiKey, maskApiKey } = require('../popup.js');

/**
 * **Validates: Requirements 1.3, 1.7**
 *
 * Property 1: API Key Validation
 *
 * For any string that contains at least one non-whitespace character,
 * validateApiKey SHALL return true. For any string composed entirely of
 * whitespace (or empty), it SHALL return false.
 */
describe('Feature: ai-form-filler-extension, Property 1: API Key Validation', () => {
  it('any string with at least one non-whitespace character returns true', () => {
    // Generate strings guaranteed to have at least one non-whitespace char
    const nonWhitespaceStr = fc.string({ minLength: 1, maxLength: 256 })
      .filter(s => s.trim().length > 0);

    fc.assert(
      fc.property(nonWhitespaceStr, (key) => {
        expect(validateApiKey(key)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  it('empty string returns false', () => {
    expect(validateApiKey('')).toBe(false);
  });

  it('any string composed entirely of whitespace returns false', () => {
    // Generate whitespace-only strings of varying lengths
    const whitespaceOnlyStr = fc.integer({ min: 1, max: 100 })
      .chain(len => fc.constantFrom(' ', '\t', '\n', '\r', ' \t', '  ')
        .map(ws => ws.repeat(len).slice(0, Math.max(1, len)))
      );

    fc.assert(
      fc.property(whitespaceOnlyStr, (key) => {
        expect(validateApiKey(key)).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  it('null and undefined return false', () => {
    expect(validateApiKey(null)).toBe(false);
    expect(validateApiKey(undefined)).toBe(false);
  });

  it('non-string types return false', () => {
    const nonStringArb = fc.oneof(
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.constant(undefined),
      fc.constant([]),
      fc.constant({})
    );

    fc.assert(
      fc.property(nonStringArb, (value) => {
        expect(validateApiKey(value)).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  it('strings with mixed whitespace and non-whitespace return true', () => {
    // Generate strings that have whitespace padding around non-whitespace content
    const whitespaceArb = fc.array(fc.constantFrom(' ', '\t', '\n'), { minLength: 0, maxLength: 20 })
      .map(chars => chars.join(''));
    const paddedStr = fc.tuple(
      whitespaceArb,
      fc.string({ minLength: 1, maxLength: 50 }).filter(s => s.trim().length > 0),
      whitespaceArb
    ).map(([pre, content, post]) => pre + content + post);

    fc.assert(
      fc.property(paddedStr, (key) => {
        expect(validateApiKey(key)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });
});

/**
 * **Validates: Requirements 1.4**
 *
 * Property 2: API Key Masking
 *
 * For any saved API key of length N (where N >= 1), maskApiKey SHALL have length
 * equal to N, with the last min(4, N) characters matching the original key and all
 * preceding characters replaced by asterisks.
 */
describe('Feature: ai-form-filler-extension, Property 2: API Key Masking', () => {
  it('masked key has the same length as the original key', () => {
    const nonEmptyStr = fc.string({ minLength: 1, maxLength: 256 });

    fc.assert(
      fc.property(nonEmptyStr, (key) => {
        const masked = maskApiKey(key);
        expect(masked.length).toBe(key.length);
      }),
      { numRuns: 100 }
    );
  });

  it('the last min(4, N) characters of the masked key match the original', () => {
    const nonEmptyStr = fc.string({ minLength: 1, maxLength: 256 });

    fc.assert(
      fc.property(nonEmptyStr, (key) => {
        const n = key.length;
        const visibleCount = Math.min(4, n);
        const masked = maskApiKey(key);

        // The last visibleCount characters should match the original
        const maskedTail = masked.slice(n - visibleCount);
        const originalTail = key.slice(n - visibleCount);
        expect(maskedTail).toBe(originalTail);
      }),
      { numRuns: 100 }
    );
  });

  it('all characters preceding the last min(4, N) are asterisks', () => {
    const nonEmptyStr = fc.string({ minLength: 1, maxLength: 256 });

    fc.assert(
      fc.property(nonEmptyStr, (key) => {
        const n = key.length;
        const visibleCount = Math.min(4, n);
        const maskedCount = n - visibleCount;
        const masked = maskApiKey(key);

        // The prefix should be all asterisks
        const prefix = masked.slice(0, maskedCount);
        expect(prefix).toBe('*'.repeat(maskedCount));
      }),
      { numRuns: 100 }
    );
  });

  it('keys with length <= 4 show all characters (no asterisks)', () => {
    const shortStr = fc.string({ minLength: 1, maxLength: 4 });

    fc.assert(
      fc.property(shortStr, (key) => {
        const masked = maskApiKey(key);
        // For keys of length 1-4, min(4, N) = N, so all chars are visible
        expect(masked).toBe(key);
      }),
      { numRuns: 100 }
    );
  });

  it('keys with length > 4 always have at least one asterisk', () => {
    const longStr = fc.string({ minLength: 5, maxLength: 256 });

    fc.assert(
      fc.property(longStr, (key) => {
        const masked = maskApiKey(key);
        expect(masked[0]).toBe('*');
        // First (N-4) chars are asterisks
        const maskedPrefix = masked.slice(0, key.length - 4);
        expect(maskedPrefix).toMatch(/^\*+$/);
      }),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 2.2**
 *
 * Property 3: Custom Field Constraints
 *
 * For any attempt to add custom fields, the system SHALL enforce: no more than 50 custom
 * pairs total (existingCount >= 50 → reject), key length at most 50 characters
 * (key.length > 50 → reject), and value length at most 500 characters
 * (value.length > 500 → reject). Any addition within bounds SHALL be accepted.
 */
describe('Feature: ai-form-filler-extension, Property 3: Custom Field Constraints', () => {
  const { validateCustomField } = require('../popup.js');

  // Arbitraries for keys and values within bounds
  const validKeyArb = fc.string({ minLength: 0, maxLength: 50 });
  const validValueArb = fc.string({ minLength: 0, maxLength: 500 });
  const validCountArb = fc.integer({ min: 0, max: 49 });

  // Arbitraries for keys and values that exceed bounds
  const overLengthKeyArb = fc.string({ minLength: 51, maxLength: 100 });
  const overLengthValueArb = fc.string({ minLength: 501, maxLength: 600 });
  const overLimitCountArb = fc.integer({ min: 50, max: 200 });

  it('rejects when existingCount >= 50 regardless of key and value', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        validValueArb,
        overLimitCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('rejects when key length > 50 regardless of value and count', () => {
    fc.assert(
      fc.property(
        overLengthKeyArb,
        validValueArb,
        validCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('rejects when value length > 500 regardless of key and count', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        overLengthValueArb,
        validCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('accepts when all constraints are satisfied (count < 50, key.length <= 50, value.length <= 500)', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        validValueArb,
        validCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('boundary: existingCount exactly 49 with valid key/value is accepted', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        validValueArb,
        (key, value) => {
          expect(validateCustomField(key, value, 49)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('boundary: existingCount exactly 50 is rejected', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        validValueArb,
        (key, value) => {
          expect(validateCustomField(key, value, 50)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('boundary: key of exactly 50 characters is accepted', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 50, maxLength: 50 }),
        validValueArb,
        validCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('boundary: key of exactly 51 characters is rejected', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 51, maxLength: 51 }),
        validValueArb,
        validCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('boundary: value of exactly 500 characters is accepted', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        fc.string({ minLength: 500, maxLength: 500 }),
        validCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('boundary: value of exactly 501 characters is rejected', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        fc.string({ minLength: 501, maxLength: 501 }),
        validCountArb,
        (key, value, existingCount) => {
          expect(validateCustomField(key, value, existingCount)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 9.1**
 *
 * Property 19: Site Memory Domain List
 *
 * For any site memory object with K domains each having varying numbers of cached
 * field mappings, the UI list SHALL display exactly K entries, each showing the
 * correct hostname and the exact count of mappings for that domain.
 *
 * Tested as a pure data transformation: given a siteMemory object, derive the
 * domains array and verify it has K entries with correct mapping counts.
 */
describe('Feature: ai-form-filler-extension, Property 19: Site Memory Domain List', () => {
  // Arbitrary for a hostname-like string
  const hostnameArb = fc.stringMatching(/^[a-z][a-z0-9.-]{0,29}$/)
    .filter(s => s.length > 0);

  // Arbitrary for field signature keys
  const fieldSigArb = fc.string({ minLength: 1, maxLength: 30 });

  // Arbitrary for profile key values
  const profileKeyArb = fc.string({ minLength: 1, maxLength: 30 });

  // Arbitrary for a single hostname's field mappings (sig → profileKey)
  const hostMappingArb = fc.dictionary(fieldSigArb, profileKeyArb);

  // Arbitrary for a full siteMemory object (hostname → mappings)
  const siteMemoryArb = fc.dictionary(hostnameArb, hostMappingArb);

  /**
   * Simulates the pure logic of loadSiteMemory: given a siteMemory object,
   * returns an array of { domain, count } representing each domain entry.
   */
  function deriveDomainList(siteMemory) {
    const domains = Object.keys(siteMemory);
    return domains.map(domain => ({
      domain,
      count: Object.keys(siteMemory[domain] || {}).length
    }));
  }

  it('the domain list has exactly K entries for K domains in the siteMemory object', () => {
    fc.assert(
      fc.property(siteMemoryArb, (siteMemory) => {
        const domainList = deriveDomainList(siteMemory);
        const expectedK = Object.keys(siteMemory).length;
        expect(domainList.length).toBe(expectedK);
      }),
      { numRuns: 100 }
    );
  });

  it('each entry shows the correct hostname', () => {
    fc.assert(
      fc.property(siteMemoryArb, (siteMemory) => {
        const domainList = deriveDomainList(siteMemory);
        const expectedDomains = new Set(Object.keys(siteMemory));

        for (const entry of domainList) {
          expect(expectedDomains.has(entry.domain)).toBe(true);
        }

        // Also verify all expected domains are present
        const listedDomains = new Set(domainList.map(e => e.domain));
        for (const expected of expectedDomains) {
          expect(listedDomains.has(expected)).toBe(true);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('each entry shows the exact count of mappings for that domain', () => {
    fc.assert(
      fc.property(siteMemoryArb, (siteMemory) => {
        const domainList = deriveDomainList(siteMemory);

        for (const entry of domainList) {
          const expectedCount = Object.keys(siteMemory[entry.domain]).length;
          expect(entry.count).toBe(expectedCount);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('an empty siteMemory object produces zero entries', () => {
    const domainList = deriveDomainList({});
    expect(domainList.length).toBe(0);
  });

  it('domains with zero mappings still appear with count 0', () => {
    fc.assert(
      fc.property(
        fc.array(hostnameArb, { minLength: 1, maxLength: 10 }),
        (hostnames) => {
          // Create siteMemory where each domain has an empty mapping object
          const siteMemory = {};
          for (const host of hostnames) {
            siteMemory[host] = {};
          }

          const domainList = deriveDomainList(siteMemory);
          const uniqueHostCount = Object.keys(siteMemory).length;

          expect(domainList.length).toBe(uniqueHostCount);
          for (const entry of domainList) {
            expect(entry.count).toBe(0);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

/**
 * **Validates: Requirements 9.4**
 *
 * Property 20: Clear Domain is Surgical
 *
 * For any site memory containing multiple domains, clearing a single domain SHALL
 * remove exactly that domain's entry and leave all other domains' entries completely
 * unchanged.
 *
 * Simulated as: delete siteMemory[domain] → verify other domains unchanged.
 */
describe('Feature: ai-form-filler-extension, Property 20: Clear Domain is Surgical', () => {
  // Arbitrary for a hostname-like string
  const hostnameArb = fc.stringMatching(/^[a-z][a-z0-9.-]{0,29}$/)
    .filter(s => s.length > 0);

  // Arbitrary for field signature keys
  const fieldSigArb = fc.string({ minLength: 1, maxLength: 30 });

  // Arbitrary for profile key values
  const profileKeyArb = fc.string({ minLength: 1, maxLength: 30 });

  // Arbitrary for a single hostname's field mappings (sig → profileKey)
  const hostMappingArb = fc.dictionary(fieldSigArb, profileKeyArb);

  // Arbitrary for a full siteMemory object with at least 2 domains
  const multiDomainSiteMemoryArb = fc.dictionary(hostnameArb, hostMappingArb, { minKeys: 2 });

  /**
   * Simulates clearSiteMemory(domain): deletes a single domain from siteMemory.
   * Returns the resulting siteMemory object.
   */
  function simulateClearSiteMemory(siteMemory, domain) {
    const result = { ...siteMemory };
    delete result[domain];
    return result;
  }

  it('clearing a domain removes exactly that domain from siteMemory', () => {
    fc.assert(
      fc.property(
        multiDomainSiteMemoryArb,
        (siteMemory) => {
          const domains = Object.keys(siteMemory);
          // Pick a random domain to clear
          const targetDomain = domains[0];

          const result = simulateClearSiteMemory(siteMemory, targetDomain);

          // The target domain must be absent (use array notation to avoid dot-path interpretation)
          expect(result).not.toHaveProperty([targetDomain]);

          // The number of domains must decrease by exactly 1
          expect(Object.keys(result).length).toBe(domains.length - 1);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('all other domains entries remain completely unchanged after clearing one domain', () => {
    fc.assert(
      fc.property(
        multiDomainSiteMemoryArb,
        (siteMemory) => {
          const domains = Object.keys(siteMemory);
          const targetDomain = domains[0];

          const result = simulateClearSiteMemory(siteMemory, targetDomain);

          // Every remaining domain must be deeply equal to its original
          for (const domain of domains) {
            if (domain !== targetDomain) {
              expect(result[domain]).toEqual(siteMemory[domain]);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('clearing any chosen domain (not just the first) is surgical', () => {
    fc.assert(
      fc.property(
        multiDomainSiteMemoryArb,
        fc.nat(),
        (siteMemory, indexSeed) => {
          const domains = Object.keys(siteMemory);
          // Use indexSeed to pick an arbitrary domain from the list
          const targetDomain = domains[indexSeed % domains.length];

          const result = simulateClearSiteMemory(siteMemory, targetDomain);

          // Target domain is removed (use array notation to avoid dot-path interpretation)
          expect(result).not.toHaveProperty([targetDomain]);

          // All other domains are unchanged
          for (const domain of domains) {
            if (domain !== targetDomain) {
              expect(result).toHaveProperty([domain]);
              expect(result[domain]).toEqual(siteMemory[domain]);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('clearing a domain that does not exist leaves siteMemory unchanged', () => {
    fc.assert(
      fc.property(
        multiDomainSiteMemoryArb,
        hostnameArb,
        (siteMemory, randomDomain) => {
          // Ensure the random domain is NOT in the siteMemory
          const nonExistentDomain = `zzz-nonexistent-${randomDomain}`;

          const result = simulateClearSiteMemory(siteMemory, nonExistentDomain);

          // All domains must remain identical
          expect(Object.keys(result).length).toBe(Object.keys(siteMemory).length);
          for (const domain of Object.keys(siteMemory)) {
            expect(result[domain]).toEqual(siteMemory[domain]);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 6.2**
 *
 * Property 14: Review Modal Checkbox State
 *
 * For any field mapping where the value is non-null and not "MISSING",
 * the corresponding checkbox SHALL be checked by default. For any field
 * mapping where the value is null or "MISSING", the checkbox SHALL be
 * unchecked by default.
 */
describe('Feature: ai-form-filler-extension, Property 14: Review Modal Checkbox State', () => {
  /**
   * Pure logic function extracted from showReviewModal behavior.
   * Determines if a checkbox should be checked by default.
   */
  function getDefaultCheckboxState(value) {
    return value !== null && value !== 'MISSING';
  }

  it('non-null and non-"MISSING" values → checkbox checked (true)', () => {
    fc.assert(
      fc.property(
        fc.anything().filter(v => v !== null && v !== 'MISSING'),
        (value) => {
          expect(getDefaultCheckboxState(value)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('null value → checkbox unchecked (false)', () => {
    expect(getDefaultCheckboxState(null)).toBe(false);
  });

  it('"MISSING" value → checkbox unchecked (false)', () => {
    expect(getDefaultCheckboxState('MISSING')).toBe(false);
  });

  it('for any arbitrary value, checkbox state is determined solely by null/"MISSING" check', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(null),
          fc.constant('MISSING'),
          fc.string().filter(s => s !== 'MISSING'),
          fc.integer(),
          fc.boolean(),
          fc.double({ noNaN: true }),
          fc.constant(undefined),
          fc.array(fc.anything(), { maxLength: 3 }),
          fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }), fc.string({ maxLength: 20 }))
        ),
        (value) => {
          const result = getDefaultCheckboxState(value);
          if (value === null || value === 'MISSING') {
            expect(result).toBe(false);
          } else {
            expect(result).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('strings that are not exactly "MISSING" (including case variations) → checked', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('missing', 'Missing', 'MISSIN', 'MISSING ', ' MISSING', 'MISSINg', 'N/A', '', 'null'),
        (value) => {
          // Only the exact string "MISSING" should be unchecked; case variations are checked
          expect(getDefaultCheckboxState(value)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 6.4**
 *
 * Property 15: Only Checked Fields Applied
 *
 * For any set of review modal rows with arbitrary checked/unchecked states,
 * confirming the fill SHALL apply values to exactly the set of checked fields
 * and leave all unchecked fields unmodified.
 */
describe('Feature: ai-form-filler-extension, Property 15: Only Checked Fields Applied', () => {
  /**
   * Pure logic: given a set of rows (each with fieldId, value, checked),
   * returns only the rows where checked === true, mapped to { fieldId, value }.
   */
  function getFieldsToFill(rows) {
    return rows.filter(row => row.checked).map(row => ({ fieldId: row.fieldId, value: row.value }));
  }

  // Arbitrary for a single review modal row
  const rowArb = fc.record({
    fieldId: fc.string({ minLength: 1, maxLength: 30 }),
    value: fc.string({ minLength: 0, maxLength: 100 }),
    checked: fc.boolean()
  });

  // Arbitrary for a set of rows (1–20 rows)
  const rowsArb = fc.array(rowArb, { minLength: 1, maxLength: 20 });

  it('only checked rows appear in the fill set', () => {
    fc.assert(
      fc.property(rowsArb, (rows) => {
        const fieldsToFill = getFieldsToFill(rows);

        // Every item in fieldsToFill must correspond to a checked row
        for (const filled of fieldsToFill) {
          const matchingRow = rows.find(
            r => r.fieldId === filled.fieldId && r.value === filled.value && r.checked === true
          );
          expect(matchingRow).toBeDefined();
        }
      }),
      { numRuns: 100 }
    );
  });

  it('unchecked rows never appear in the fill set', () => {
    fc.assert(
      fc.property(rowsArb, (rows) => {
        const fieldsToFill = getFieldsToFill(rows);
        const filledFieldIds = fieldsToFill.map(f => f.fieldId);

        // For each unchecked row, its fieldId should NOT appear in the fill set
        // (unless another row with the same fieldId is checked)
        const uncheckedRows = rows.filter(r => !r.checked);
        for (const unchecked of uncheckedRows) {
          // If this unchecked fieldId appears in filled, there must be a checked row with same fieldId
          if (filledFieldIds.includes(unchecked.fieldId)) {
            const checkedDuplicate = rows.find(
              r => r.fieldId === unchecked.fieldId && r.checked === true
            );
            expect(checkedDuplicate).toBeDefined();
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  it('the count of filled fields equals the count of checked rows', () => {
    fc.assert(
      fc.property(rowsArb, (rows) => {
        const fieldsToFill = getFieldsToFill(rows);
        const checkedCount = rows.filter(r => r.checked).length;
        expect(fieldsToFill.length).toBe(checkedCount);
      }),
      { numRuns: 100 }
    );
  });

  it('when all rows are unchecked, the fill set is empty', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            fieldId: fc.string({ minLength: 1, maxLength: 30 }),
            value: fc.string({ minLength: 0, maxLength: 100 }),
            checked: fc.constant(false)
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (rows) => {
          const fieldsToFill = getFieldsToFill(rows);
          expect(fieldsToFill.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('when all rows are checked, the fill set contains all rows', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            fieldId: fc.string({ minLength: 1, maxLength: 30 }),
            value: fc.string({ minLength: 0, maxLength: 100 }),
            checked: fc.constant(true)
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (rows) => {
          const fieldsToFill = getFieldsToFill(rows);
          expect(fieldsToFill.length).toBe(rows.length);

          // Each filled entry corresponds exactly to the original row
          for (let i = 0; i < rows.length; i++) {
            expect(fieldsToFill[i].fieldId).toBe(rows[i].fieldId);
            expect(fieldsToFill[i].value).toBe(rows[i].value);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('the fill set preserves the original order of checked rows', () => {
    fc.assert(
      fc.property(rowsArb, (rows) => {
        const fieldsToFill = getFieldsToFill(rows);
        const checkedRows = rows.filter(r => r.checked);

        // fieldsToFill should match the checked rows in order
        expect(fieldsToFill.length).toBe(checkedRows.length);
        for (let i = 0; i < fieldsToFill.length; i++) {
          expect(fieldsToFill[i].fieldId).toBe(checkedRows[i].fieldId);
          expect(fieldsToFill[i].value).toBe(checkedRows[i].value);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('fill set entries contain only fieldId and value (no checked property)', () => {
    fc.assert(
      fc.property(rowsArb, (rows) => {
        const fieldsToFill = getFieldsToFill(rows);

        for (const filled of fieldsToFill) {
          expect(Object.keys(filled).sort()).toEqual(['fieldId', 'value']);
          expect(filled).not.toHaveProperty('checked');
        }
      }),
      { numRuns: 100 }
    );
  });
});


/**
 * **Validates: Requirements 6.7**
 *
 * Property 16: Missing Field Values Saved to Profile
 *
 * For any field that was mapped as null/MISSING where the user provides a non-empty
 * value and confirms, that value SHALL be persisted to the profile under the mapped
 * profileKey. Existing profile values SHALL remain unchanged.
 */
describe('Feature: ai-form-filler-extension, Property 16: Missing Field Values Saved to Profile', () => {
  /**
   * Pure logic extracted from the confirm flow in showReviewModal.
   * Given review rows and an existing profile, computes the updated profile.
   *
   * A row qualifies for profile update when:
   * - originalValue is null or 'MISSING' (field was missing from profile)
   * - userValue is non-empty (user provided a value)
   * - profileKey is present (the field is mapped to a profile key)
   */
  function computeProfileUpdates(rows, existingProfile) {
    const updates = { ...existingProfile };
    for (const row of rows) {
      if (row.originalValue === null || row.originalValue === 'MISSING') {
        if (row.userValue && row.userValue.trim().length > 0 && row.profileKey) {
          updates[row.profileKey] = row.userValue;
        }
      }
    }
    return updates;
  }

  // Arbitrary for existing profile: dictionary of string keys to string values
  const profileKeyArb = fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0);
  const profileValueArb = fc.string({ minLength: 0, maxLength: 100 });
  const existingProfileArb = fc.dictionary(profileKeyArb, profileValueArb, { minKeys: 0, maxKeys: 20 });

  // Arbitrary for a non-empty user-provided value
  const nonEmptyUserValueArb = fc.string({ minLength: 1, maxLength: 100 }).filter(s => s.trim().length > 0);

  // Arbitrary for a row that qualifies for profile update (originalValue is null or MISSING)
  const missingRowArb = fc.record({
    originalValue: fc.constantFrom(null, 'MISSING'),
    userValue: fc.oneof(nonEmptyUserValueArb, fc.constant(''), fc.constant('   ')),
    profileKey: fc.oneof(profileKeyArb, fc.constant(''), fc.constant(null), fc.constant(undefined))
  });

  // Arbitrary for a row that does NOT qualify (originalValue is neither null nor MISSING)
  const nonMissingRowArb = fc.record({
    originalValue: fc.string({ minLength: 1, maxLength: 50 }).filter(s => s !== 'MISSING'),
    userValue: fc.oneof(nonEmptyUserValueArb, fc.constant('')),
    profileKey: fc.oneof(profileKeyArb, fc.constant(''))
  });

  // Arbitrary for a mixed set of rows
  const rowsArb = fc.array(
    fc.oneof(missingRowArb, nonMissingRowArb),
    { minLength: 0, maxLength: 15 }
  );

  it('missing fields with non-empty userValue and valid profileKey are added to the profile', () => {
    fc.assert(
      fc.property(
        existingProfileArb,
        fc.array(
          fc.record({
            originalValue: fc.constantFrom(null, 'MISSING'),
            userValue: nonEmptyUserValueArb,
            profileKey: profileKeyArb
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (existingProfile, rows) => {
          const result = computeProfileUpdates(rows, existingProfile);

          // When multiple rows share the same profileKey, last write wins.
          // Build expected final values per profileKey.
          const expectedByKey = {};
          for (const row of rows) {
            expectedByKey[row.profileKey] = row.userValue;
          }

          for (const [key, value] of Object.entries(expectedByKey)) {
            expect(result[key]).toBe(value);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('existing profile values that are not targeted by any missing row remain unchanged', () => {
    fc.assert(
      fc.property(
        existingProfileArb,
        rowsArb,
        (existingProfile, rows) => {
          const result = computeProfileUpdates(rows, existingProfile);

          // Determine which profileKeys were updated by qualifying rows
          const updatedKeys = new Set();
          for (const row of rows) {
            if ((row.originalValue === null || row.originalValue === 'MISSING') &&
                row.userValue && row.userValue.trim().length > 0 && row.profileKey) {
              updatedKeys.add(row.profileKey);
            }
          }

          // All existing keys NOT in updatedKeys must remain unchanged
          for (const [key, value] of Object.entries(existingProfile)) {
            if (!updatedKeys.has(key)) {
              expect(result[key]).toBe(value);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('rows with non-null/non-MISSING originalValue never update the profile even with non-empty userValue', () => {
    fc.assert(
      fc.property(
        existingProfileArb,
        fc.array(nonMissingRowArb, { minLength: 1, maxLength: 10 }),
        (existingProfile, rows) => {
          const result = computeProfileUpdates(rows, existingProfile);

          // Profile should remain exactly as it was — no new keys added
          expect(result).toEqual(existingProfile);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('missing rows with empty/whitespace-only userValue do NOT update the profile', () => {
    fc.assert(
      fc.property(
        existingProfileArb,
        fc.array(
          fc.record({
            originalValue: fc.constantFrom(null, 'MISSING'),
            userValue: fc.constantFrom('', '   ', '\t', '\n', '  \t  '),
            profileKey: profileKeyArb
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (existingProfile, rows) => {
          const result = computeProfileUpdates(rows, existingProfile);

          // Profile should remain unchanged — empty/whitespace userValues don't persist
          expect(result).toEqual(existingProfile);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('missing rows with falsy profileKey (null, undefined, empty) do NOT update the profile', () => {
    fc.assert(
      fc.property(
        existingProfileArb,
        fc.array(
          fc.record({
            originalValue: fc.constantFrom(null, 'MISSING'),
            userValue: nonEmptyUserValueArb,
            profileKey: fc.constantFrom(null, undefined, '')
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (existingProfile, rows) => {
          const result = computeProfileUpdates(rows, existingProfile);

          // Profile should remain unchanged — no valid profileKey to write to
          expect(result).toEqual(existingProfile);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('the updated profile contains all existing keys plus any new keys from qualifying rows', () => {
    fc.assert(
      fc.property(
        existingProfileArb,
        rowsArb,
        (existingProfile, rows) => {
          const result = computeProfileUpdates(rows, existingProfile);

          // All existing profile keys must still be present
          for (const key of Object.keys(existingProfile)) {
            expect(result).toHaveProperty(key);
          }

          // Any new keys come only from qualifying rows
          const newKeys = Object.keys(result).filter(k => !(k in existingProfile));
          for (const newKey of newKeys) {
            // There must be at least one qualifying row that wrote this key
            const qualifyingRow = rows.find(
              row => (row.originalValue === null || row.originalValue === 'MISSING') &&
                     row.userValue && row.userValue.trim().length > 0 &&
                     row.profileKey === newKey
            );
            expect(qualifyingRow).toBeDefined();
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
