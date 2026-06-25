# Requirements Document

## Introduction

A personal-use Chrome extension (Manifest V3) that automatically fills web forms using locally stored profile data. The extension uses the Google Gemini API (gemini-1.5-flash) to intelligently map form fields to the user's profile data. It runs entirely client-side with no backend, no hosting, and no build tools — loaded as an unpacked extension. A per-site memory system caches field-to-profile-key mappings to minimize repeat API calls, and a review-before-fill modal ensures the user always has final control over what gets filled.

## Glossary

- **Extension**: The Chrome extension application loaded as an unpacked extension in Chrome
- **Popup**: The browser action popup UI (popup.html) displayed when the user clicks the extension icon
- **Content_Script**: The JavaScript (content.js) injected into web pages to interact with form fields
- **Service_Worker**: The background service worker (background.js) that orchestrates API calls and data flow
- **Profile**: A structured set of personal data fields stored in chrome.storage.local used for form filling
- **Gemini_API**: The Google Generative Language API (gemini-1.5-flash model at generativelanguage.googleapis.com)
- **Site_Memory**: A per-domain cache of field-signature-to-profile-key mappings stored in chrome.storage.local
- **Field_Signature**: A stable identifier for a form field derived from its name, id, or normalized label text (in priority order)
- **Review_Modal**: An in-page overlay injected by the Content_Script that shows proposed fill values for user confirmation
- **Profile_Key**: A named key within the Profile object (e.g., "firstName", "email") that a field maps to
- **Custom_Field**: A user-defined key-value pair added to the Profile beyond the default fields

## Requirements

### Requirement 1: Gemini API Key Management

**User Story:** As a user, I want to store and manage my Gemini API key securely within the extension, so that the extension can authenticate with the Gemini API without exposing my key.

#### Acceptance Criteria

1. THE Popup SHALL display a "Get Gemini API Key" button that opens https://aistudio.google.com/apikey in a new browser tab
2. THE Popup SHALL display a password-type input field (maximum 256 characters) and a "Save" button for entering the Gemini API key
3. WHEN the user clicks the "Save" button with a key value that contains at least one non-whitespace character, THE Popup SHALL trim leading and trailing whitespace and persist the trimmed API key to chrome.storage.local
4. WHEN an API key has been previously saved, THE Popup SHALL display a masked confirmation showing the text "Key saved:" followed by the last 4 characters of the key, with all preceding characters replaced by asterisks
5. THE Extension SHALL load the API key at runtime from chrome.storage.local and never hardcode the key in source code
6. IF the API key is missing or empty when a fill action is triggered, THEN THE Service_Worker SHALL return an error message indicating the API key must be configured before filling
7. WHEN the user clicks the "Save" button with an empty or whitespace-only value, THE Popup SHALL display an inline validation message indicating that a non-empty API key is required and SHALL NOT persist the value

### Requirement 2: Profile Data Management

**User Story:** As a user, I want to create and edit a personal profile with my commonly used form data, so that the extension can fill forms with accurate information.

#### Acceptance Criteria

1. THE Popup SHALL display editable fields for: full name, first name, last name, email, phone, address line 1, address line 2, city, state, postal code, country, date of birth, gender, LinkedIn URL, GitHub URL, website/portfolio, current company, and job title
2. THE Popup SHALL provide an interface to add and remove custom key-value pairs to the Profile beyond the default fields, supporting a maximum of 50 custom pairs with key length up to 50 characters and value length up to 500 characters
3. WHEN the user clicks the "Save Profile" button, THE Popup SHALL persist all profile fields (including custom fields) to chrome.storage.local, allowing any combination of fields to be empty or populated
4. WHEN the Popup is opened, THE Popup SHALL load and display previously saved profile data from chrome.storage.local, showing empty fields for any profile keys that have no saved value
5. WHEN a profile save operation completes successfully, THE Popup SHALL display a status/toast message confirming the save for at least 3 seconds
6. IF a chrome.storage.local write fails during profile save, THEN THE Popup SHALL display an error message indicating the save did not complete and preserve the user's entered data in the form

### Requirement 3: Form Field Scraping

**User Story:** As a user, I want the extension to detect all fillable fields on a web page, so that the AI can determine the best values for each field.

#### Acceptance Criteria

1. WHEN the user triggers a fill action, THE Content_Script SHALL identify all visible and enabled fillable form fields on the active page including input elements (text, email, tel, number, date, url types), textarea elements, select elements, contenteditable elements, and elements with role="textbox"
2. WHEN a fillable field is identified, THE Content_Script SHALL collect contextual metadata for that field: id, name, type, placeholder, associated label text (via `for` attribute or parent label), aria-label, the text content of the nearest preceding sibling or parent element up to 80 characters, and the full options list (for select elements)
3. WHEN field metadata has been collected, THE Content_Script SHALL send the complete metadata array to the Service_Worker via chrome.runtime.sendMessage
4. IF no fillable form fields are found on the page, THEN THE Content_Script SHALL display a notification to the user indicating no forms were detected, visible for at least 3 seconds
5. WHEN identifying fillable fields, THE Content_Script SHALL exclude fields that are hidden (display:none or visibility:hidden or type="hidden"), disabled, or readonly

### Requirement 4: Gemini API Integration

**User Story:** As a user, I want the extension to use AI to intelligently match form fields to my profile data, so that forms are filled accurately without manual field-by-field mapping.

#### Acceptance Criteria

1. WHEN the Service_Worker receives field metadata, THE Service_Worker SHALL construct a prompt containing the field list with all collected context and the user's Profile JSON
2. THE Service_Worker SHALL instruct the Gemini_API to return only valid JSON mapping each field identifier to the best matching profile value, or null when no suitable data exists
3. THE Service_Worker SHALL call the Gemini_API REST endpoint (generativelanguage.googleapis.com) using the gemini-1.5-flash model with a temperature setting of 0.1 for deterministic output
4. WHEN the Gemini_API returns a response, THE Service_Worker SHALL parse the JSON by stripping markdown code fences (```json ... ```) and attempting JSON.parse on the cleaned string
5. IF the Gemini_API response is malformed or unparseable after stripping code fences, THEN THE Service_Worker SHALL retry the API call exactly once and, if the retry also fails parsing, return an error message to the Content_Script indicating the AI response could not be interpreted
6. WHEN the Service_Worker successfully parses the field-to-value mapping, THE Service_Worker SHALL send the mapping back to the Content_Script via Chrome messaging
7. IF a network failure or rate limit error occurs during the API call, THEN THE Service_Worker SHALL return an error message to the Content_Script distinguishing between connectivity failure and rate limiting, without retrying
8. IF the Gemini_API call does not receive a response within 30 seconds, THEN THE Service_Worker SHALL abort the request and return a timeout error message to the Content_Script

### Requirement 5: Per-Site Memory System

**User Story:** As a user, I want the extension to remember which profile fields map to which form fields on sites I visit repeatedly, so that repeat visits are faster and use fewer API calls.

#### Acceptance Criteria

1. THE Service_Worker SHALL store Site_Memory as a mapping from page hostname to an object of Field_Signature-to-Profile_Key pairs in chrome.storage.local
2. THE Service_Worker SHALL derive the Field_Signature using a priority order of: field name attribute, then id attribute, then label text normalized by trimming whitespace and converting to lowercase; IF a field has none of these attributes, THEN THE Service_Worker SHALL exclude that field from Site_Memory caching and process it via the Gemini_API on every visit
3. WHEN the Service_Worker receives field metadata for a domain with existing Site_Memory, THE Service_Worker SHALL resolve cached Profile_Key mappings to current Profile values and use them directly without calling the Gemini_API
4. WHEN cached mappings exist but unmatched fields remain, THE Service_Worker SHALL send only the unmatched fields to the Gemini_API
5. WHEN a successful fill is confirmed by the user, THE Service_Worker SHALL save the field-to-Profile_Key mappings for that domain to Site_Memory
6. IF a cached Field_Signature no longer matches any field on the page (form structure changed), THEN THE Service_Worker SHALL treat the unmatched signature as stale and process those fields as new
7. THE Site_Memory SHALL store Profile_Key references (not raw values) so that updated Profile data flows through automatically on subsequent fills
8. IF a cached Profile_Key no longer exists in the user's Profile when resolving Site_Memory, THEN THE Service_Worker SHALL treat that field as unmatched and send it to the Gemini_API for fresh mapping

### Requirement 6: Review-Before-Fill Modal

**User Story:** As a user, I want to review and edit proposed form values before they are applied, so that I maintain control over what data is submitted.

#### Acceptance Criteria

1. WHEN fill values are ready, THE Content_Script SHALL inject a scrollable in-page Review_Modal with self-contained styles, a z-index of 2147483647, a maximum height of 80% of the viewport, and isolation from host page styles
2. THE Review_Modal SHALL display each field in a row containing: the detected field label/name, an editable input showing the proposed value, and a checkbox (checked by default for fields with values, unchecked by default for fields with null or "MISSING" values) to include or exclude the field
3. THE Review_Modal SHALL display a "Confirm & Fill" button and a "Cancel" button
4. WHEN the user clicks "Confirm & Fill", THE Content_Script SHALL apply only the included (checked) field values to the form and then close the Review_Modal
5. WHEN the user clicks "Cancel", THE Content_Script SHALL close the Review_Modal without modifying any form fields
6. WHEN the Gemini_API indicates a field needs data the user does not have (value is null or "MISSING"), THE Review_Modal SHALL visually distinguish that field from fields with proposed values and allow the user to enter a value inline
7. WHEN the user confirms the fill and has provided a value for a previously missing field, THE Content_Script SHALL save that value to the Profile in chrome.storage.local under the Profile_Key that was mapped to that field
8. THE Extension SHALL never auto-submit a form — filling is the terminal action; the user submits manually

### Requirement 7: Form Filling Execution

**User Story:** As a user, I want filled form values to be properly recognized by modern JavaScript frameworks, so that forms built with React, Vue, or Angular register the programmatically set values.

#### Acceptance Criteria

1. WHEN applying values to input and textarea form fields, THE Content_Script SHALL use the native value setter (via Object.getOwnPropertyDescriptor on HTMLInputElement.prototype or HTMLTextAreaElement.prototype respectively) to ensure React/Vue/Angular controlled components detect the change
2. WHEN applying values, THE Content_Script SHALL dispatch input (with bubbles: true), change (with bubbles: true), and blur events on each filled field in sequence
3. WHEN filling a select element, THE Content_Script SHALL match the best option by first comparing against the option value attribute (case-insensitive), then by visible text content (case-insensitive); IF no match is found, THEN the field SHALL be skipped and reported as unfilled
4. WHEN fields have been filled, THE Content_Script SHALL briefly highlight each filled field with a green border for 1.5 seconds as visual confirmation
5. WHEN filling is complete, THE Content_Script SHALL display a status notification for at least 3 seconds indicating the number of fields successfully filled
6. IF a field cannot be filled due to a type mismatch or element access error, THEN THE Content_Script SHALL skip that field and include it in the count of unfilled fields reported to the user

### Requirement 8: Popup Fill Trigger and Status

**User Story:** As a user, I want to trigger form filling from the popup and receive clear feedback on the result, so that I can fill forms on demand with confidence.

#### Acceptance Criteria

1. THE Popup SHALL display a "Fill This Form" button that triggers the fill action on the currently active tab and becomes disabled while a fill operation is in progress to prevent concurrent triggers
2. WHEN the fill action is triggered, THE Popup SHALL display sequential status messages corresponding to each phase of the process: "Scanning fields…" during field detection, "Consulting AI…" during the Gemini_API call, and "Ready for review" when fill values have been sent to the Content_Script, where each message remains visible until replaced by the next status update
3. IF an error occurs during the fill process, THEN THE Popup SHALL display an error message indicating the cause (missing API key, network failure, or no fields found) and re-enable the "Fill This Form" button
4. IF the active tab is a restricted page where content scripts cannot be injected (such as chrome:// URLs, about: pages, or browser internal pages), THEN THE Popup SHALL display an error message indicating that form filling is not available on the current page and SHALL NOT attempt to send messages to the tab

### Requirement 9: Site Memory Management UI

**User Story:** As a user, I want to view and manage cached site memory from the popup, so that I can clear stale mappings or reset memory for specific domains.

#### Acceptance Criteria

1. THE Popup SHALL display a "Manage Site Memory" section listing all domains that have saved field mappings along with the count of cached field mappings per domain
2. THE Popup SHALL provide a button to clear Site_Memory for an individual domain
3. THE Popup SHALL provide a "Clear All" button to clear all Site_Memory at once
4. WHEN Site_Memory is cleared for a domain, THE Popup SHALL remove that domain's entry from chrome.storage.local and immediately update the displayed list without requiring a page reload
5. WHEN no Site_Memory entries exist, THE Popup SHALL display an informational message indicating no saved site memory

### Requirement 10: Extension Manifest and Permissions

**User Story:** As a user, I want the extension to declare only the minimum required permissions, so that it functions correctly while respecting the principle of least privilege.

#### Acceptance Criteria

1. THE Extension SHALL include a manifest.json file with "manifest_version" set to 3 and containing all required Manifest V3 fields (name, version, manifest_version)
2. THE Extension SHALL declare a "permissions" array containing exactly: "storage", "activeTab", and "scripting", with no additional permissions
3. THE Extension SHALL declare a "host_permissions" array containing exactly: "https://generativelanguage.googleapis.com/*" and "<all_urls>", with no additional host permissions
4. THE Extension SHALL register background.js as the service worker under "background.service_worker", popup.html as the default popup under "action.default_popup", and content.js as a content script under "content_scripts" with a matches pattern of ["<all_urls>"]
5. IF the manifest.json is loaded into Chrome as an unpacked extension, THEN THE Extension SHALL load without permission warnings or manifest validation errors

### Requirement 11: Error Handling and Robustness

**User Story:** As a user, I want the extension to handle failures gracefully with clear messaging, so that I understand what went wrong and how to fix it.

#### Acceptance Criteria

1. THE Service_Worker SHALL handle all asynchronous operations such that no unhandled promise rejections crash or disable the extension service worker
2. THE Extension SHALL validate all chrome.storage.local reads by checking for undefined, null, or incorrect type before using the data; IF validation fails, THEN the Extension SHALL use empty/default values and report the error to the user
3. IF the Gemini_API returns an invalid or empty response after the retry attempt, THEN THE Service_Worker SHALL return an actionable error message to the Content_Script stating that the AI response could not be interpreted and suggesting the user try again
4. IF a network error occurs during the Gemini_API call, THEN THE Service_Worker SHALL distinguish between connectivity failures (no response received) and rate limit errors (HTTP 429 status) and return distinct messages with corrective guidance for each
5. THE Content_Script SHALL operate on fields present in the DOM at the time of trigger without waiting or polling for dynamically loaded content
6. IF the Content_Script fails to inject or communicate with the Service_Worker, THEN THE Extension SHALL display an error message indicating the page may not support the extension

### Requirement 12: Code Quality and Security

**User Story:** As a developer, I want the codebase to follow security best practices and maintain readability, so that the extension remains maintainable and safe.

#### Acceptance Criteria

1. THE Extension SHALL use vanilla JavaScript with no build tools, frameworks, or npm dependencies
2. THE Extension SHALL include a source code comment warning to never commit the API key to version control in every file that references the API key
3. THE Extension SHALL use clear function names, modular helper functions, and comments on non-obvious logic throughout all source files
4. THE Extension SHALL use pure HTML and CSS for the Popup UI with clean, minimal, modern styling that respects the user's system color scheme preference via prefers-color-scheme media query

### Requirement 13: Documentation

**User Story:** As a user, I want a README file that explains how to install, configure, and use the extension, so that I can set it up without confusion.

#### Acceptance Criteria

1. THE Extension SHALL include a README.md file containing separately headed sections for each of the following topics: extension overview, installation instructions, API key setup, profile configuration, fill workflow usage, per-site memory explanation, and privacy/key-safety
2. THE README.md installation section SHALL provide step-by-step instructions including navigating to chrome://extensions, enabling Developer Mode, clicking "Load unpacked", and selecting the extension directory
3. THE README.md API key setup section SHALL include the URL https://aistudio.google.com/apikey and describe how to enter and save the key in the Popup
4. THE README.md fill workflow section SHALL describe the sequence: triggering fill from the Popup, reviewing proposed values in the Review_Modal, editing or excluding individual fields, and confirming to apply values
5. THE README.md privacy section SHALL state that the API key and profile data are stored locally in chrome.storage.local, that only field metadata is sent to the Gemini_API, and that users should not commit their API key to version control
