# Implementation Plan: AI Form Filler Extension

## Overview

Implement a personal-use Chrome Extension (Manifest V3) in vanilla JavaScript with no build tools or frameworks. The extension fills web forms using locally stored profile data and the Google Gemini API. Tasks are ordered by dependency: manifest scaffold → service worker → content script → popup UI → property-based tests → documentation.

## Tasks

- [x] 1. Scaffold the project — manifest.json and file structure
  - [x] 1.1 Create manifest.json with all required MV3 fields
    - Set `manifest_version: 3`, `name`, `version`
    - Declare `permissions`: `["storage", "activeTab", "scripting"]`
    - Declare `host_permissions`: `["https://generativelanguage.googleapis.com/*", "<all_urls>"]`
    - Register `background.js` as `background.service_worker`
    - Register `popup.html` as `action.default_popup`
    - Register `content.js` as a content script with `matches: ["<all_urls>"]`
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_

  - [x] 1.2 Create stub files for all source files
    - Create empty stubs: `background.js`, `content.js`, `popup.html`, `popup.js`, `popup.css`, `README.md`, `tests/properties.test.js`
    - Add top-of-file comment in every file that references the API key warning never to commit it to version control
    - _Requirements: 12.1, 12.2_

- [x] 2. Implement the Service Worker (`background.js`)
  - [x] 2.1 Implement `deriveFieldSignature(field)` pure function
    - Return `field.name` if non-empty, else `field.id` if non-empty, else `field.label.trim().toLowerCase()` if non-empty, else `null`
    - _Requirements: 5.2_

  - [x] 2.2 Write property test for `deriveFieldSignature` — Property 9
    - **Property 9: Field Signature Priority**
    - **Validates: Requirements 5.2**

  - [x] 2.3 Implement `parseGeminiResponse(responseText)` pure function
    - Extract text from `response.candidates[0].content.parts[0].text`
    - Strip leading/trailing markdown code fences (`` ```json ``, `` ``` ``)
    - Return parsed JSON object or `null` on failure
    - _Requirements: 4.4, 4.5_

  - [x] 2.4 Write property test for `parseGeminiResponse` — Property 8
    - **Property 8: Gemini Response Parsing Round-Trip**
    - **Validates: Requirements 4.4**

  - [x] 2.5 Implement `buildPrompt(fields, profile)` pure function
    - For each field emit a descriptor line including all non-empty attributes (name, id, type, placeholder, label, aria-label, nearby text, options)
    - Append the full `JSON.stringify(profile, null, 2)` block
    - Return the full prompt string
    - _Requirements: 4.1, 4.2_

  - [x] 2.6 Write property test for `buildPrompt` — Property 7
    - **Property 7: Prompt Construction Completeness**
    - **Validates: Requirements 4.1**

  - [x] 2.7 Implement `resolveSiteMemory(siteMemory, profile)` pure function
    - Resolve each `{signature → profileKey}` pair to `profile[profileKey]`
    - Exclude entries where `profileKey` is absent from the current profile
    - Return `{signature → resolvedValue}` map
    - _Requirements: 5.3, 5.7, 5.8_

  - [x] 2.8 Write property tests for `resolveSiteMemory` — Properties 10, 11, 12
    - **Property 10: Site Memory Resolution**
    - **Property 11: Site Memory Handles Invalid Entries**
    - **Property 12: Unmatched Field Partitioning**
    - **Validates: Requirements 5.3, 5.4, 5.6, 5.7, 5.8**

  - [x] 2.9 Implement `callGemini(apiKey, fields, profile)` async function
    - POST to `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key={apiKey}`
    - Use `generationConfig: { temperature: 0.1 }`
    - Use `AbortController` with 30-second timeout; return timeout error message on abort
    - On parse failure, retry once; if retry also fails return error message
    - On HTTP 429 return rate-limit error message; on other network errors return connectivity error message
    - _Requirements: 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 11.1_

  - [x] 2.10 Implement `saveSiteMemory(hostname, fieldToProfileKey)` async function
    - Read existing `siteMemory` from `chrome.storage.local`
    - Merge new mappings for the given hostname and write back
    - Ensure other hostnames are not mutated
    - _Requirements: 5.1, 5.5_

  - [x] 2.11 Write property test for `saveSiteMemory` / site memory domain isolation — Property 13
    - **Property 13: Confirmed Fill Persists Site Memory**
    - **Validates: Requirements 5.5**

  - [x] 2.12 Implement `safeGet(result, key, defaultValue)` pure helper
    - Return default when value is `undefined`, `null`, or wrong type
    - _Requirements: 11.2_

  - [x] 2.13 Write property test for `safeGet` — Property 21
    - **Property 21: Storage Validation Uses Defaults**
    - **Validates: Requirements 11.2**

  - [x] 2.14 Implement the `chrome.runtime.onMessage` handler and message routing
    - Route `"startFill"` → load storage, resolve site memory, call Gemini if needed, send `"showReview"` to content script
    - Route `"fieldData"` from content script into the fill pipeline
    - Route `"fillConfirmed"` → call `saveSiteMemory` and update new profile values
    - Send `"statusUpdate"` messages to the popup for each phase (`"Scanning fields…"`, `"Consulting AI…"`, `"Ready for review"`)
    - Return structured errors for missing API key, network failures, timeouts, parse failures
    - Wrap all async operations in try/catch with no unhandled rejections
    - _Requirements: 1.6, 4.6, 4.7, 4.8, 5.4, 5.5, 8.2, 11.1, 11.3, 11.4_

- [x] 3. Checkpoint — Service Worker
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement the Content Script (`content.js`)
  - [x] 4.1 Implement `findLabelText(el)` helper
    - Priority: `<label for=id>` → parent `<label>` → `aria-label` attribute → preceding sibling/parent text (≤ 80 chars)
    - _Requirements: 3.2_

  - [x] 4.2 Implement `collectFieldMeta(el)` function
    - Collect: `fieldId` (generated), `tag`, `type`, `name`, `id`, `placeholder`, `label` (via `findLabelText`), `ariaLabel`, `nearbyText`, `options` (for select)
    - _Requirements: 3.2_

  - [x] 4.3 Write property test for `collectFieldMeta` — Property 6
    - **Property 6: Field Metadata Collection**
    - **Validates: Requirements 3.2**

  - [x] 4.4 Implement `scrapeFields()` function
    - Query: `input[type=text], input[type=email], input[type=tel], input[type=number], input[type=date], input[type=url], textarea, select, [contenteditable=true], [role=textbox]`
    - Exclude: `display:none`, `visibility:hidden`, `type=hidden`, `disabled`, `readonly`
    - Return `FieldMeta[]`; if empty, display 3-second notification and notify service worker
    - _Requirements: 3.1, 3.3, 3.4, 3.5_

  - [x] 4.5 Write property test for `scrapeFields` visibility/disabled filter — Property 5
    - **Property 5: Field Visibility Filter**
    - **Validates: Requirements 3.1, 3.5**

  - [x] 4.6 Implement `fillField(el, value)` function
    - Use `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype | HTMLTextAreaElement.prototype, 'value').set` to apply value
    - Dispatch `input` (bubbles: true), `change` (bubbles: true), `blur` (bubbles: true) in sequence
    - _Requirements: 7.1, 7.2_

  - [x] 4.7 Write property test for `fillField` — Property 17
    - **Property 17: Fill Dispatches Native Setter and Events**
    - **Validates: Requirements 7.1, 7.2**

  - [x] 4.8 Implement `fillSelect(el, value)` function
    - Pass 1: case-insensitive match on `option.value`
    - Pass 2: case-insensitive match on `option.textContent.trim()`
    - Dispatch events on match; return `false` if no match
    - _Requirements: 7.3_

  - [x] 4.9 Write property test for `fillSelect` — Property 18
    - **Property 18: Select Matching Priority**
    - **Validates: Requirements 7.3**

  - [x] 4.10 Implement `showReviewModal(mapping)` function
    - Inject a scrollable overlay with `z-index: 2147483647`, max height 80vh, self-contained styles
    - Render one row per field: label/name, editable input pre-filled with proposed value, checkbox (checked for non-null/non-MISSING values, unchecked otherwise)
    - Visually distinguish null/MISSING fields from fields with values
    - Include "Confirm & Fill" and "Cancel" buttons
    - On cancel: remove modal, make no DOM changes
    - On confirm: collect checked rows, call fill logic, send `"fillConfirmed"` to service worker with mappings and any new profile values
    - Apply green border highlight for 1.5 seconds on each filled field
    - Display status notification (≥ 3s) with count of filled vs. unfilled fields
    - Wrap each field fill in try/catch; accumulate unfilled count
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 7.4, 7.5, 7.6_

  - [x] 4.11 Write property test for review modal checkbox default state — Property 14
    - **Property 14: Review Modal Checkbox State**
    - **Validates: Requirements 6.2**

  - [x] 4.12 Write property test for confirmed fill applies only checked fields — Property 15
    - **Property 15: Only Checked Fields Applied**
    - **Validates: Requirements 6.4**

  - [x] 4.13 Write property test for missing field values saved to profile — Property 16
    - **Property 16: Missing Field Values Saved to Profile**
    - **Validates: Requirements 6.7**

  - [x] 4.14 Register `chrome.runtime.onMessage` listener in content script
    - Handle `"scrapeFields"`: call `scrapeFields()` and reply with `{action: "fieldData", fields}`
    - Handle `"showReview"`: call `showReviewModal(mapping)`
    - Handle `"fillError"`: display inline error notification
    - _Requirements: 3.3, 6.1, 11.6_

- [x] 5. Checkpoint — Content Script
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement the Popup UI (`popup.html` + `popup.css` + `popup.js`)
  - [x] 6.1 Build popup.html markup structure
    - API key section: "Get Gemini API Key" button, password input (max 256 chars), "Save" button, masked key display area
    - Profile section: 18 labeled input fields (fullName, firstName, lastName, email, phone, addressLine1, addressLine2, city, state, postalCode, country, dateOfBirth, gender, linkedinUrl, githubUrl, website, company, jobTitle), custom fields container with add/remove rows, "Save Profile" button, status message area
    - Fill trigger section: "Fill This Form" button, status message area
    - Site memory section: domain list container, "Clear All" button, empty-state message
    - _Requirements: 1.1, 1.2, 2.1, 2.2, 8.1, 9.1, 9.3, 9.5_

  - [x] 6.2 Write popup.css with light/dark theme support
    - Use `prefers-color-scheme` media query for dark mode styles
    - Clean, minimal, modern styling with no external dependencies
    - Style all sections: API key, profile form, fill trigger, site memory list
    - _Requirements: 12.4_

  - [x] 6.3 Implement `validateApiKey(value)` and `maskApiKey(key)` pure functions in popup.js
    - `validateApiKey`: return `true` if trimmed string has at least one non-whitespace character
    - `maskApiKey`: return string of `*` for all chars except last `min(4, N)` which are shown as-is
    - _Requirements: 1.3, 1.4, 1.7_

  - [x] 6.4 Write property tests for `validateApiKey` and `maskApiKey` — Properties 1, 2
    - **Property 1: API Key Validation**
    - **Property 2: API Key Masking**
    - **Validates: Requirements 1.3, 1.4, 1.7**

  - [x] 6.5 Implement `saveApiKey()` and API key display logic
    - On save: trim input, validate with `validateApiKey`; if valid persist to `chrome.storage.local`, update masked display; if invalid show inline validation message without persisting
    - On load: read `geminiApiKey` from storage; if present render `maskApiKey(key)` display
    - _Requirements: 1.3, 1.4, 1.7_

  - [x] 6.6 Implement `validateCustomField(key, value, existingCount)` pure function
    - Reject if `existingCount >= 50`, or key length > 50, or value length > 500
    - _Requirements: 2.2_

  - [x] 6.7 Write property test for `validateCustomField` — Property 3
    - **Property 3: Custom Field Constraints**
    - **Validates: Requirements 2.2**

  - [x] 6.8 Implement `loadProfile()` and `saveProfile()` functions
    - `loadProfile`: read from `chrome.storage.local`, populate all 18 default inputs and render custom field rows; use `safeGet` for missing keys
    - `saveProfile`: collect all fields including custom pairs, validate custom fields, write to storage; show ≥ 3s success toast or inline error on storage failure; preserve entered data on error
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 11.2_

  - [x] 6.9 Write property test for profile data round-trip — Property 4
    - **Property 4: Profile Data Round-Trip**
    - **Validates: Requirements 2.3, 2.4**

  - [x] 6.10 Implement custom field add/remove UI logic
    - "Add custom field" button appends a new key-value row up to the 50-pair limit
    - Each row has a remove button that deletes that row
    - _Requirements: 2.2_

  - [x] 6.11 Implement `loadSiteMemory()` and `clearSiteMemory(domain)` functions
    - `loadSiteMemory`: read `siteMemory` from storage; render domain list with per-domain mapping count and a "Clear" button; show empty-state message when no entries
    - `clearSiteMemory(domain)`: remove domain key from `siteMemory` in storage; re-render list immediately; if `domain` is `null`, clear all entries
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_

  - [x] 6.12 Write property tests for site memory UI — Properties 19, 20
    - **Property 19: Site Memory Domain List**
    - **Property 20: Clear Domain is Surgical**
    - **Validates: Requirements 9.1, 9.4**

  - [x] 6.13 Implement `triggerFill()` function and fill status display
    - Detect restricted pages (`chrome://`, `about:`, `edge://` etc.) and show error without sending a message
    - Disable "Fill This Form" button while operation in progress
    - Display sequential status messages: `"Scanning fields…"` → `"Consulting AI…"` → `"Ready for review"` as status updates arrive from service worker
    - Re-enable button and show error message if any phase fails
    - _Requirements: 8.1, 8.2, 8.3, 8.4_

  - [x] 6.14 Implement `init()` and bind all event handlers
    - Call `loadProfile()`, `loadSiteMemory()`, and API key display on DOMContentLoaded
    - Bind: "Get Gemini API Key" → open `https://aistudio.google.com/apikey` in new tab
    - Bind: "Save" (API key) → `saveApiKey()`
    - Bind: "Save Profile" → `saveProfile()`
    - Bind: "Fill This Form" → `triggerFill()`
    - Bind: "Clear All" (site memory) → `clearSiteMemory(null)`
    - _Requirements: 1.1, 1.2, 2.3, 2.4, 8.1, 9.3_

- [x] 7. Checkpoint — Popup UI
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Implement property-based tests (`tests/properties.test.js`)
  - [x] 8.1 Set up fast-check test file and import all pure functions under test
    - Import or inline-copy pure logic functions (they must be importable/testable without Chrome APIs)
    - Configure minimum 100 iterations per property
    - Tag each test with `Feature: ai-form-filler-extension, Property {N}: {title}`
    - _Requirements: 12.1_

  - [x] 8.2 Implement property tests for service worker pure functions
    - Properties 7, 8, 9, 10, 11, 12, 13, 21 (`buildPrompt`, `parseGeminiResponse`, `deriveFieldSignature`, `resolveSiteMemory`, `saveSiteMemory`, `safeGet`)
    - _Requirements: 4.1, 4.4, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 11.2_

  - [x] 8.3 Implement property tests for content script pure functions
    - Properties 5, 6, 14, 15, 16, 17, 18 (`scrapeFields` filter, `collectFieldMeta`, modal checkbox state, checked-only apply, missing-field save, `fillField`, `fillSelect`)
    - _Requirements: 3.1, 3.2, 3.5, 6.2, 6.4, 6.7, 7.1, 7.2, 7.3_

  - [x] 8.4 Implement property tests for popup pure functions
    - Properties 1, 2, 3, 4, 19, 20 (`validateApiKey`, `maskApiKey`, `validateCustomField`, profile round-trip, site memory list count, clear domain)
    - _Requirements: 1.3, 1.4, 1.7, 2.2, 2.3, 2.4, 9.1, 9.4_

- [x] 9. Write README.md documentation
  - [x] 9.1 Write all required README sections
    - Sections: Extension Overview, Installation Instructions (chrome://extensions → Developer Mode → Load unpacked), API Key Setup (https://aistudio.google.com/apikey), Profile Configuration, Fill Workflow Usage (trigger → review modal → confirm), Per-Site Memory Explanation, Privacy & Key Safety
    - Installation section: include exact steps — navigate to `chrome://extensions`, enable Developer Mode, click "Load unpacked", select the extension directory
    - Privacy section: state data stored in `chrome.storage.local`, only field metadata sent to Gemini, warning not to commit API key to version control
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5_

- [x] 10. Final checkpoint — Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP delivery
- Pure functions should be exported (or duplicated) to be testable in Node.js without Chrome extension APIs
- fast-check is the only external dependency — used only in the test file (`tests/properties.test.js`)
- Each task references specific requirements and design sections for traceability
- Property tests validate universal correctness; unit tests validate specific behaviors and edge cases
- The extension must load as an unpacked extension in Chrome with no build step

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1", "2.3", "2.5", "2.7", "2.12"] },
    { "id": 2, "tasks": ["2.2", "2.4", "2.6", "2.8", "2.9", "2.10", "2.13", "6.3"] },
    { "id": 3, "tasks": ["2.11", "2.14", "4.1", "6.6"] },
    { "id": 4, "tasks": ["4.2", "4.4", "4.6", "4.8", "6.5", "6.8", "6.11"] },
    { "id": 5, "tasks": ["4.3", "4.5", "4.7", "4.9", "4.10", "6.4", "6.7", "6.9", "6.10", "6.12"] },
    { "id": 6, "tasks": ["4.11", "4.12", "4.13", "4.14", "6.13"] },
    { "id": 7, "tasks": ["6.1", "6.2", "6.14"] },
    { "id": 8, "tasks": ["8.1"] },
    { "id": 9, "tasks": ["8.2", "8.3", "8.4"] },
    { "id": 10, "tasks": ["9.1"] }
  ]
}
```
