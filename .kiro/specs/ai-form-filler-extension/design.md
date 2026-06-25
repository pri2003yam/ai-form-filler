# Design Document: AI Form Filler Extension

## Overview

The AI Form Filler is a Chrome Extension (Manifest V3) that intelligently fills web forms by combining locally stored user profile data with Google Gemini's language model for field-to-profile mapping. The extension runs entirely client-side with no backend infrastructure, loaded as an unpacked extension during development.

### Key Design Goals

- **Zero infrastructure**: No server, no build tools, no npm — vanilla JS loaded directly by Chrome
- **Privacy-first**: Profile data and API key stay in `chrome.storage.local`; only field metadata (never values) is sent to Gemini
- **Framework-aware filling**: Uses native value setters and synthetic events so React/Vue/Angular controlled inputs register changes
- **Minimal API calls**: Per-site memory caches field mappings by hostname, reducing repeat Gemini calls to zero for known forms
- **User control**: A review modal always sits between AI output and form mutation

### File Structure

```
ai-form-filler/
├── manifest.json          # MV3 manifest
├── background.js          # Service worker — orchestrates API + storage
├── content.js             # Content script — DOM scraping, modal, filling
├── popup.html             # Popup UI markup
├── popup.css              # Popup styles (light/dark via prefers-color-scheme)
├── popup.js               # Popup logic — profile, API key, site memory UI
├── styles.css             # Content script injected styles (modal)
└── README.md              # User-facing documentation
```

## Architecture

### Component Diagram

```mermaid
graph TB
    subgraph "Chrome Browser"
        subgraph "Extension Context"
            SW[Service Worker<br/>background.js]
            POPUP[Popup UI<br/>popup.html/js/css]
            STORAGE[(chrome.storage.local)]
        end
        subgraph "Web Page Context"
            CS[Content Script<br/>content.js]
            DOM[Page DOM]
            MODAL[Review Modal<br/>injected overlay]
        end
    end
    GEMINI[Gemini REST API<br/>generativelanguage.googleapis.com]

    POPUP -->|"chrome.storage.local API"| STORAGE
    SW -->|"chrome.storage.local API"| STORAGE
    POPUP -->|"chrome.runtime.sendMessage"| SW
    CS -->|"chrome.runtime.sendMessage"| SW
    SW -->|"chrome.tabs.sendMessage"| CS
    CS -->|"DOM manipulation"| DOM
    CS -->|"inject/remove"| MODAL
    SW -->|"HTTPS fetch"| GEMINI
```

### Data Flow — Fill Action Sequence

```mermaid
sequenceDiagram
    participant U as User
    participant P as Popup
    participant SW as Service Worker
    participant CS as Content Script
    participant G as Gemini API
    participant S as chrome.storage.local

    U->>P: Click "Fill This Form"
    P->>SW: {action: "startFill", tabId}
    SW->>CS: {action: "scrapeFields"}
    CS->>CS: Scan DOM for fields
    CS->>SW: {action: "fieldData", fields: [...]}
    SW->>S: Load profile, siteMemory, apiKey
    S-->>SW: {profile, siteMemory, apiKey}
    SW->>SW: Resolve cached mappings
    alt Uncached fields remain
        SW->>G: POST prompt (field metadata + profile)
        G-->>SW: JSON mapping response
        SW->>SW: Parse & merge with cached
    end
    SW->>CS: {action: "showReview", mapping: {...}}
    CS->>CS: Inject Review Modal
    U->>CS: Edit values, check/uncheck, confirm
    CS->>CS: Fill form fields (native setter + events)
    CS->>SW: {action: "fillConfirmed", mappings: {...}}
    SW->>S: Update siteMemory for hostname
    P-->>U: Status: "Ready for review"
```

### Message Protocol

All inter-component communication uses `chrome.runtime.sendMessage` / `chrome.tabs.sendMessage` with a structured message envelope:

| Direction | action | Payload |
|-----------|--------|---------|
| Popup → SW | `"startFill"` | `{ tabId }` |
| SW → CS | `"scrapeFields"` | `{}` |
| CS → SW | `"fieldData"` | `{ fields: FieldMeta[] }` |
| SW → CS | `"showReview"` | `{ mapping: Record<fieldId, { value, profileKey }> }` |
| SW → CS | `"fillError"` | `{ error: string }` |
| CS → SW | `"fillConfirmed"` | `{ hostname, mappings: Record<sig, profileKey>, newProfileValues: Record<key, value> }` |
| SW → Popup | `"statusUpdate"` | `{ phase: string, message: string }` |

## Components and Interfaces

### 1. Service Worker (`background.js`)

The orchestration hub. Handles all Gemini API calls (no CORS from service worker context), reads/writes storage, and routes messages.

#### Key Functions

```javascript
/**
 * Entry point — listens to all incoming messages and routes by action.
 */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => { ... });

/**
 * Calls the Gemini REST API with field metadata + profile.
 * @param {string} apiKey
 * @param {FieldMeta[]} fields - Unmatched fields needing AI mapping
 * @param {object} profile - User's full profile object
 * @returns {Promise<Record<string, string|null>>} field-to-value mapping
 * Retries once on parse failure. Aborts after 30s timeout.
 */
async function callGemini(apiKey, fields, profile) { ... }

/**
 * Constructs the prompt string sent to Gemini.
 * @param {FieldMeta[]} fields
 * @param {object} profile
 * @returns {string}
 */
function buildPrompt(fields, profile) { ... }

/**
 * Parses the Gemini response text, stripping markdown fences.
 * @param {string} responseText
 * @returns {object|null} Parsed JSON or null if unparseable
 */
function parseGeminiResponse(responseText) { ... }

/**
 * Resolves cached site memory against current profile.
 * @param {object} siteMemory - { [signature]: profileKey }
 * @param {object} profile
 * @returns {Record<string, string|null>} resolved values
 */
function resolveSiteMemory(siteMemory, profile) { ... }

/**
 * Derives a field signature from metadata (name > id > normalized label).
 * @param {FieldMeta} field
 * @returns {string|null} Signature or null if field lacks identifiers
 */
function deriveFieldSignature(field) { ... }

/**
 * Merges AI results into site memory and persists.
 * @param {string} hostname
 * @param {Record<string, string>} fieldToProfileKey mappings
 */
async function saveSiteMemory(hostname, fieldToProfileKey) { ... }
```

### 2. Content Script (`content.js`)

Injected into all pages. Responsible for DOM interaction: scraping fields, rendering the review modal, and executing the fill.

#### Key Functions

```javascript
/**
 * Scans the DOM for all visible, enabled, fillable fields.
 * @returns {FieldMeta[]} Array of field metadata objects
 */
function scrapeFields() { ... }

/**
 * Collects contextual metadata for a single field element.
 * @param {HTMLElement} el
 * @returns {FieldMeta}
 */
function collectFieldMeta(el) { ... }

/**
 * Finds the associated label text for a field element.
 * Priority: for-attribute label > parent label > aria-label > preceding sibling text
 * @param {HTMLElement} el
 * @returns {string}
 */
function findLabelText(el) { ... }

/**
 * Injects the review modal into the page.
 * @param {Record<string, {value, profileKey, label}>} mapping
 */
function showReviewModal(mapping) { ... }

/**
 * Applies a value to a form field using the native setter trick.
 * Dispatches input, change, blur events in sequence.
 * @param {HTMLElement} el
 * @param {string} value
 */
function fillField(el, value) { ... }

/**
 * Matches a value to a select element's options.
 * @param {HTMLSelectElement} el
 * @param {string} value
 * @returns {boolean} true if matched and set, false if skipped
 */
function fillSelect(el, value) { ... }
```

### 3. Popup (`popup.js`)

Manages the extension popup UI: API key entry, profile editing, fill trigger, and site memory management.

#### Key Functions

```javascript
/**
 * Initializes popup: loads saved state and binds event handlers.
 */
function init() { ... }

/**
 * Saves API key to storage after trimming and validation.
 */
async function saveApiKey() { ... }

/**
 * Loads/saves profile data from/to chrome.storage.local.
 */
async function loadProfile() { ... }
async function saveProfile() { ... }

/**
 * Triggers the fill action on the active tab.
 */
async function triggerFill() { ... }

/**
 * Loads and renders the site memory management list.
 */
async function loadSiteMemory() { ... }

/**
 * Clears site memory for a single domain or all domains.
 */
async function clearSiteMemory(domain) { ... }
```

### 4. Interfaces / Types (JSDoc)

```javascript
/**
 * @typedef {Object} FieldMeta
 * @property {string} fieldId - Unique identifier for DOM lookup (generated)
 * @property {string} tag - "input" | "textarea" | "select" | "contenteditable"
 * @property {string} type - input type attribute (or "textarea"/"select")
 * @property {string} name - name attribute
 * @property {string} id - id attribute
 * @property {string} placeholder - placeholder text
 * @property {string} label - resolved label text
 * @property {string} ariaLabel - aria-label value
 * @property {string} nearbyText - nearest preceding text (up to 80 chars)
 * @property {string[]} options - option values for select elements
 */

/**
 * @typedef {Object} Profile
 * @property {string} fullName
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} email
 * @property {string} phone
 * @property {string} addressLine1
 * @property {string} addressLine2
 * @property {string} city
 * @property {string} state
 * @property {string} postalCode
 * @property {string} country
 * @property {string} dateOfBirth
 * @property {string} gender
 * @property {string} linkedinUrl
 * @property {string} githubUrl
 * @property {string} website
 * @property {string} company
 * @property {string} jobTitle
 * @property {Object<string,string>} customFields - user-defined key-value pairs
 */

/**
 * @typedef {Object} SiteMemoryEntry
 * @property {Object<string, string>} fieldMappings - { [fieldSignature]: profileKey }
 */
```

## Data Models

### chrome.storage.local Schema

All persistent state lives in `chrome.storage.local` under the following keys:

```javascript
{
  // API Key — stored as plain string (max 256 chars, trimmed)
  "geminiApiKey": "AIzaSy...",

  // User profile — flat object with optional customFields map
  "profile": {
    "fullName": "Jane Doe",
    "firstName": "Jane",
    "lastName": "Doe",
    "email": "jane@example.com",
    "phone": "+1-555-0100",
    "addressLine1": "123 Main St",
    "addressLine2": "Apt 4B",
    "city": "Portland",
    "state": "OR",
    "postalCode": "97201",
    "country": "United States",
    "dateOfBirth": "1990-05-15",
    "gender": "Female",
    "linkedinUrl": "https://linkedin.com/in/janedoe",
    "githubUrl": "https://github.com/janedoe",
    "website": "https://janedoe.dev",
    "company": "Acme Corp",
    "jobTitle": "Software Engineer",
    "customFields": {
      "university": "MIT",
      "graduationYear": "2012"
    }
  },

  // Per-site memory — keyed by hostname
  "siteMemory": {
    "jobs.example.com": {
      "first_name": "firstName",      // fieldSignature → profileKey
      "last_name": "lastName",
      "email": "email",
      "phone_number": "phone"
    },
    "forms.another.com": {
      "applicant-name": "fullName",
      "contact-email": "email"
    }
  }
}
```

### Field Signature Derivation Algorithm

```
function deriveFieldSignature(field):
    if field.name is non-empty string:
        return field.name
    if field.id is non-empty string:
        return field.id
    if field.label is non-empty string:
        return field.label.trim().toLowerCase()
    return null  // field cannot be cached
```

This produces stable identifiers that survive page reloads. The priority order (name > id > label) reflects that `name` is the most semantically stable HTML attribute for form fields, `id` is usually stable but occasionally auto-generated, and label text is a last resort.

### Gemini API Request/Response Format

**Request** (POST to `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key={API_KEY}`):

```json
{
  "contents": [{
    "parts": [{
      "text": "<constructed prompt>"
    }]
  }],
  "generationConfig": {
    "temperature": 0.1
  }
}
```

**Prompt Construction Algorithm**:

```
function buildPrompt(fields, profile):
    fieldDescriptions = for each field in fields:
        parts = []
        if field.name: parts.push("name=\"{field.name}\"")
        if field.id: parts.push("id=\"{field.id}\"")
        if field.type: parts.push("type=\"{field.type}\"")
        if field.placeholder: parts.push("placeholder=\"{field.placeholder}\"")
        if field.label: parts.push("label=\"{field.label}\"")
        if field.ariaLabel: parts.push("aria-label=\"{field.ariaLabel}\"")
        if field.nearbyText: parts.push("nearby text: \"{field.nearbyText}\"")
        if field.options.length > 0: parts.push("options: [{field.options.join(', ')}]")
        yield "- Field: {parts.join(', ')}"

    return """
You are a form-filling assistant. Given a list of form fields and a user profile,
return a JSON object mapping each field's identifier (use name if available, else id,
else label) to the best matching profile value.

Rules:
- Return ONLY valid JSON, no explanation
- Use null for fields that have no suitable profile data
- For select fields, pick the option value that best matches
- Match intelligently (e.g., "fname" → firstName, "dob" → dateOfBirth)

Form fields:
{fieldDescriptions.join('\n')}

User profile:
{JSON.stringify(profile, null, 2)}

Return JSON mapping field identifiers to values:
"""
```

**Response Parsing Algorithm**:

```
function parseGeminiResponse(responseText):
    // Extract text from Gemini response structure
    text = response.candidates[0].content.parts[0].text

    // Strip markdown code fences if present
    cleaned = text.replace(/^```json?\n?/, '').replace(/\n?```$/, '').trim()

    try:
        return JSON.parse(cleaned)
    catch:
        return null
```

### Native Value Setter + Event Dispatch (Framework Compatibility)

```javascript
function fillField(el, value) {
    // Use native setter to bypass React/Vue/Angular getters
    const descriptor = Object.getOwnPropertyDescriptor(
        el.tagName === 'TEXTAREA' 
            ? HTMLTextAreaElement.prototype 
            : HTMLInputElement.prototype,
        'value'
    );
    if (descriptor && descriptor.set) {
        descriptor.set.call(el, value);
    } else {
        el.value = value;  // fallback for non-standard elements
    }

    // Dispatch synthetic events that frameworks listen to
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
}
```

### Select Element Matching Algorithm

```
function fillSelect(selectEl, value):
    normalizedValue = value.toLowerCase()
    
    // Pass 1: match against option.value (case-insensitive)
    for option in selectEl.options:
        if option.value.toLowerCase() === normalizedValue:
            selectEl.value = option.value
            dispatch events
            return true
    
    // Pass 2: match against option.textContent (case-insensitive)
    for option in selectEl.options:
        if option.textContent.trim().toLowerCase() === normalizedValue:
            selectEl.value = option.value
            dispatch events
            return true
    
    return false  // no match — skip this field
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: API Key Validation

*For any* string that contains at least one non-whitespace character, saving it as an API key SHALL persist the trimmed version to storage. Conversely, *for any* string composed entirely of whitespace characters (or empty), saving SHALL be rejected and storage SHALL remain unchanged.

**Validates: Requirements 1.3, 1.7**

### Property 2: API Key Masking

*For any* saved API key of length N (where N ≥ 1), the masked display SHALL have length equal to N, with the last min(4, N) characters matching the original key and all preceding characters replaced by asterisks.

**Validates: Requirements 1.4**

### Property 3: Custom Field Constraints

*For any* attempt to add custom fields to a profile, the system SHALL enforce: no more than 50 custom pairs total, key length at most 50 characters, and value length at most 500 characters. Any addition exceeding these bounds SHALL be rejected while preserving existing valid entries.

**Validates: Requirements 2.2**

### Property 4: Profile Data Round-Trip

*For any* valid profile object (containing any combination of populated and empty fields, with 0–50 custom fields), saving to chrome.storage.local and then loading SHALL produce an object deeply equal to the original.

**Validates: Requirements 2.3, 2.4**

### Property 5: Field Visibility Filter

*For any* set of DOM elements including inputs, textareas, selects, and contenteditable elements with arbitrary visibility/disabled/readonly states, the field scraper SHALL return exactly the subset that is visible (not display:none, not visibility:hidden, not type=hidden), enabled (not disabled), and not readonly.

**Validates: Requirements 3.1, 3.5**

### Property 6: Field Metadata Collection

*For any* visible fillable field element with arbitrary combinations of id, name, type, placeholder, label, aria-label, and nearby text attributes, the metadata collector SHALL include every non-empty attribute in the resulting FieldMeta object with its original value preserved.

**Validates: Requirements 3.2**

### Property 7: Prompt Construction Completeness

*For any* non-empty list of FieldMeta objects and any profile object, the constructed prompt string SHALL contain every field's identifier (name, id, or label), every non-empty field attribute, and the full profile JSON serialization.

**Validates: Requirements 4.1**

### Property 8: Gemini Response Parsing Round-Trip

*For any* valid JSON object, wrapping it in markdown code fences (```json ... ```, ``` ... ```, or no fences) and passing it through parseGeminiResponse SHALL produce an object deeply equal to the original JSON.

**Validates: Requirements 4.4**

### Property 9: Field Signature Priority

*For any* FieldMeta object, deriveFieldSignature SHALL return the name attribute if non-empty, otherwise the id attribute if non-empty, otherwise the label text trimmed and lowercased if non-empty, otherwise null. The result SHALL be deterministic for the same input.

**Validates: Requirements 5.2**

### Property 10: Site Memory Resolution

*For any* site memory mapping {signature → profileKey} and any current profile, resolveSiteMemory SHALL return values by looking up each profileKey in the current profile. The resolved values SHALL always reflect the current profile state (not stale cached values).

**Validates: Requirements 5.3, 5.7**

### Property 11: Site Memory Handles Invalid Entries

*For any* site memory containing signatures that do not match current page fields, OR containing profileKeys that no longer exist in the current profile, those entries SHALL be excluded from resolved results and the corresponding fields SHALL be treated as unmatched (requiring fresh API mapping).

**Validates: Requirements 5.6, 5.8**

### Property 12: Unmatched Field Partitioning

*For any* set of page fields and any site memory for that hostname, the set of fields sent to the Gemini API SHALL be exactly those fields whose signatures are NOT present in site memory OR whose cached profileKey is invalid — and no cached field SHALL be sent to the API.

**Validates: Requirements 5.4**

### Property 13: Confirmed Fill Persists Site Memory

*For any* confirmed fill action with a set of field-to-profileKey mappings and a hostname, after persistence the site memory for that hostname SHALL contain all confirmed mappings, and site memory for other hostnames SHALL remain unchanged.

**Validates: Requirements 5.5**

### Property 14: Review Modal Checkbox State

*For any* field mapping where the value is non-null and not "MISSING", the corresponding checkbox SHALL be checked by default. *For any* field mapping where the value is null or "MISSING", the checkbox SHALL be unchecked by default.

**Validates: Requirements 6.2**

### Property 15: Only Checked Fields Applied

*For any* set of review modal rows with arbitrary checked/unchecked states, confirming the fill SHALL apply values to exactly the set of checked fields and leave all unchecked fields unmodified.

**Validates: Requirements 6.4**

### Property 16: Missing Field Values Saved to Profile

*For any* field that was mapped as null/MISSING where the user provides a non-empty value and confirms, that value SHALL be persisted to the profile under the mapped profileKey. Existing profile values SHALL remain unchanged.

**Validates: Requirements 6.7**

### Property 17: Fill Dispatches Native Setter and Events

*For any* input or textarea element and any string value, fillField SHALL invoke the native value setter (from HTMLInputElement.prototype or HTMLTextAreaElement.prototype) and then dispatch exactly three events in order: input (bubbles:true), change (bubbles:true), blur (bubbles:true).

**Validates: Requirements 7.1, 7.2**

### Property 18: Select Matching Priority

*For any* select element with N options and any target value string, fillSelect SHALL first attempt case-insensitive match against option.value attributes, and only if no match is found, attempt case-insensitive match against option.textContent. If neither pass matches, the field SHALL be skipped (return false).

**Validates: Requirements 7.3**

### Property 19: Site Memory Domain List

*For any* site memory object with K domains each having varying numbers of cached field mappings, the UI list SHALL display exactly K entries, each showing the correct hostname and the exact count of mappings for that domain.

**Validates: Requirements 9.1**

### Property 20: Clear Domain is Surgical

*For any* site memory containing multiple domains, clearing a single domain SHALL remove exactly that domain's entry and leave all other domains' entries completely unchanged.

**Validates: Requirements 9.4**

### Property 21: Storage Validation Uses Defaults

*For any* chrome.storage.local read that returns undefined, null, a non-object type, or a partial object missing expected keys, the validation layer SHALL substitute appropriate defaults (empty string for scalars, empty object for profile/siteMemory) without throwing exceptions.

**Validates: Requirements 11.2**

## Error Handling

### Error Categories and User Messaging

| Error Condition | Source | User Message | Recovery |
|----------------|--------|--------------|----------|
| API key missing/empty | Service Worker | "Please configure your Gemini API key in the extension popup." | User enters key |
| Network failure (no response) | Service Worker | "Could not reach the Gemini API. Check your internet connection." | User retries |
| Rate limited (HTTP 429) | Service Worker | "Gemini API rate limit reached. Please wait a moment and try again." | Wait and retry |
| Response timeout (30s) | Service Worker | "The AI request timed out. Please try again." | User retries |
| Malformed AI response (after retry) | Service Worker | "Could not interpret the AI response. Please try again." | User retries |
| No form fields found | Content Script | "No fillable form fields detected on this page." (3s notification) | User navigates to form |
| Restricted page (chrome://, about:) | Popup | "Form filling is not available on this page." | User navigates away |
| Storage write failure | Popup | "Could not save data. Please try again." | User retries |
| Content script injection failure | Popup | "This page may not support the extension. Try refreshing." | User refreshes |
| Field fill failure (type mismatch) | Content Script | Silently skipped; counted in "X fields could not be filled" summary | None needed |

### Error Handling Strategy

1. **Service Worker**: Wrap all async operations in try/catch. Use AbortController with 30s timeout for fetch calls. Never let unhandled rejections propagate — always respond with a structured error message.

2. **Content Script**: Wrap individual field fills in try/catch so one failed field doesn't abort the entire fill operation. Accumulate unfilled count and report at end.

3. **Popup**: Catch all chrome.storage and chrome.runtime errors. Display inline error messages. Never leave the UI in a broken state (always re-enable buttons on error).

4. **Storage Reads**: Every `chrome.storage.local.get()` result is validated with a helper:
```javascript
function safeGet(result, key, defaultValue) {
    const val = result[key];
    if (val === undefined || val === null || typeof val !== typeof defaultValue) {
        return defaultValue;
    }
    return val;
}
```

## Testing Strategy

### Testing Approach

This extension uses a **dual testing approach**:
- **Property-based tests** for universal correctness properties (pure logic functions)
- **Example-based unit tests** for specific behaviors, edge cases, and integration points
- **Manual testing** for Chrome extension integration (messaging, storage, actual page fills)

### Property-Based Testing

**Library**: [fast-check](https://github.com/dubzzz/fast-check) (JavaScript PBT library)

**Configuration**:
- Minimum 100 iterations per property test
- Each test tagged with: `Feature: ai-form-filler-extension, Property {N}: {title}`

**Testable Pure Functions** (extracted for PBT):
- `deriveFieldSignature(field)` — Property 9
- `buildPrompt(fields, profile)` — Property 7
- `parseGeminiResponse(text)` — Property 8
- `resolveSiteMemory(siteMemory, profile)` — Properties 10, 11, 12
- `fillSelect(selectEl, value)` — Property 18
- `maskApiKey(key)` — Property 2
- `validateApiKey(value)` — Property 1
- `validateCustomField(key, value, existingCount)` — Property 3
- `safeGet(result, key, defaultValue)` — Property 21

**Test File**: `tests/properties.test.js` (run with a test runner like Vitest or Jest that supports fast-check)

### Example-Based Unit Tests

**Coverage targets**:
- API key save/load flow with specific keys
- Profile CRUD with concrete data
- Specific DOM structures for field scraping
- Gemini retry logic with mocked fetch
- Review modal confirm/cancel flows
- Restricted page detection for known URL patterns

### Manual/Integration Testing

- Load as unpacked extension in Chrome
- Fill forms on popular sites (LinkedIn, GitHub, generic contact forms)
- Verify React/Vue/Angular apps register filled values
- Test with expired/invalid API keys
- Test on pages with dynamically loaded forms
- Verify site memory persists across browser restarts

### Test Organization

```
ai-form-filler/
├── tests/
│   ├── properties.test.js     # Property-based tests (fast-check)
│   ├── unit/
│   │   ├── background.test.js # Service worker unit tests
│   │   ├── content.test.js    # Content script unit tests
│   │   └── popup.test.js      # Popup logic unit tests
│   └── fixtures/
│       └── dom-samples.js     # Sample DOM structures for testing
└── ...
```

