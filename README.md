<!-- WARNING: Never commit your Gemini API key to version control. -->
<!-- The API key is stored in chrome.storage.local and must remain private. -->

# AI Form Filler

A Chrome extension that intelligently fills web forms using your locally stored profile data and the Google Gemini API. It maps form fields to your personal information using AI, learns your preferences per site, and always lets you review values before anything is filled.

## Key Features

- **AI-powered field matching** — Uses Google Gemini (gemini-1.5-flash) to intelligently map form fields to your profile data
- **Per-site memory** — Caches field mappings by hostname so repeat visits skip the AI call entirely
- **Review before fill** — An in-page modal shows proposed values for every field; you confirm before anything changes
- **Framework-aware** — Works with React, Vue, Angular, and vanilla HTML forms using native value setters and synthetic events
- **Privacy-first** — Your data stays in local browser storage; only field metadata (never your values) is sent to the API
- **Zero infrastructure** — No server, no build tools, no npm. Pure vanilla JS loaded as an unpacked Chrome extension

## Installation Instructions

1. Download or clone this repository to a local directory on your machine.

2. Open Chrome and navigate to:
   ```
   chrome://extensions
   ```

3. Enable **Developer Mode** using the toggle in the top-right corner of the page.

4. Click the **"Load unpacked"** button that appears after enabling Developer Mode.

5. In the file picker dialog, select the root directory of this extension (the folder containing `manifest.json`).

6. The extension icon will appear in your Chrome toolbar. Pin it for easy access by clicking the puzzle piece icon and toggling the pin next to "AI Form Filler".

## API Key Setup

The extension uses the Google Gemini API to match form fields to your profile data. You need a free API key to get started.

### Generate Your Key

1. Visit the API key page: **https://aistudio.google.com/apikey**
2. Sign in with your Google account.
3. Click "Create API Key" and copy the generated key.

### Save the Key in the Extension

1. Click the AI Form Filler extension icon in your toolbar to open the popup.
2. Paste your API key into the password field under the API Key section.
3. Click the **"Save"** button.
4. You'll see a masked confirmation (e.g., `Key saved: ****Abc1`) indicating the key is stored.

> **Security note:** Your API key is stored locally in `chrome.storage.local`. It is never sent anywhere except to the Gemini API endpoint. Never commit your API key to version control.

## Profile Configuration

Your profile contains the personal data used to fill forms. Open the extension popup and scroll to the Profile section.

### Default Fields

The extension provides 18 default profile fields:

| Field | Description |
|-------|-------------|
| Full Name | Your complete name |
| First Name | Given name |
| Last Name | Family name |
| Email | Email address |
| Phone | Phone number |
| Address Line 1 | Street address |
| Address Line 2 | Apartment, suite, unit, etc. |
| City | City or locality |
| State | State, province, or region |
| Postal Code | ZIP or postal code |
| Country | Country name |
| Date of Birth | Date of birth |
| Gender | Gender |
| LinkedIn URL | LinkedIn profile URL |
| GitHub URL | GitHub profile URL |
| Website / Portfolio | Personal website or portfolio URL |
| Current Company | Current employer |
| Job Title | Current job title |

Fill in whichever fields are relevant to you — any combination can be left empty.

### Custom Fields

For data that doesn't fit the defaults (e.g., university name, graduation year, certifications):

1. Scroll to the "Custom Fields" area in the popup.
2. Enter a key name (up to 50 characters) and a value (up to 500 characters).
3. Click the add button to include the custom field.
4. You can add up to 50 custom key-value pairs.
5. Click **"Save Profile"** to persist everything.

Custom fields are used by the AI just like default fields when matching form inputs.

## Fill Workflow Usage

The fill workflow follows a trigger → review → confirm pattern that keeps you in control at every step.

### Step 1: Trigger

1. Navigate to any web page with a form you want to fill.
2. Click the extension icon and press the **"Fill This Form"** button.
3. The popup will display status updates as it works:
   - "Scanning fields…" — detecting form fields on the page
   - "Consulting AI…" — sending field metadata to Gemini for mapping
   - "Ready for review" — proposed values are ready

### Step 2: Review Modal

A floating overlay appears on the page showing every detected field with:

- The field label or name
- An editable input with the proposed value
- A checkbox to include or exclude that field from filling

Fields where the AI couldn't find a match are shown unchecked and visually distinguished so you can enter a value manually if desired.

### Step 3: Edit and Confirm

- **Edit** any proposed value directly in the modal input fields.
- **Uncheck** any field you don't want filled.
- **Check** a previously unchecked field and type a value to fill it.
- Click **"Confirm & Fill"** to apply all checked values to the form.
- Click **"Cancel"** to dismiss the modal without changing anything.

After confirming, filled fields are briefly highlighted with a green border, and a notification reports how many fields were successfully filled.

> **Note:** The extension never auto-submits forms. After filling, you review and submit the form yourself.

## Per-Site Memory

The per-site memory system makes repeat visits faster by caching which profile fields map to which form fields on each website.

### How It Works

- After you confirm a fill, the extension saves the mapping of each field's signature (derived from its `name`, `id`, or label) to the corresponding profile key for that hostname.
- On your next visit to the same site, cached mappings are resolved directly from your current profile — no API call needed.
- If the site's form structure changes (fields added or removed), only the new/changed fields are sent to the AI while cached fields resolve instantly.

### Benefits

- **Faster fills** — Cached sites fill almost instantly without waiting for an API response.
- **Fewer API calls** — Once a site is learned, subsequent visits cost zero API usage.
- **Always current** — Memory stores profile *key references*, not values. If you update your email in your profile, every cached site will use the new email automatically.

### Managing Site Memory

1. Open the extension popup and scroll to the "Manage Site Memory" section.
2. You'll see a list of domains with the count of cached field mappings for each.
3. Click the delete button next to a domain to clear memory for that specific site.
4. Click **"Clear All"** to remove all site memory at once.

When memory is cleared for a domain, the next fill on that site will use the AI to re-map all fields.

## Privacy & Key Safety

### Data Storage

All extension data is stored locally in your browser using `chrome.storage.local`:

- **API key** — stored locally, sent only to `generativelanguage.googleapis.com`
- **Profile data** — stored locally, never sent to any external service
- **Site memory** — stored locally as field-to-key mappings (no actual profile values)

### What Gets Sent to the Gemini API

When you trigger a fill, the extension sends **only field metadata** to the Gemini API:

- Field names, IDs, types, placeholders, labels, and nearby text
- Your profile structure (keys and values) for matching purposes

The API call is made directly from the extension's service worker to Google's endpoint. No data passes through any third-party server.

### Key Safety

> ⚠️ **Never commit your API key to version control.**

- Your API key is stored in `chrome.storage.local` and is not part of the extension source files.
- If you fork or share this repository, your key will not be included.
- Add any local configuration files to `.gitignore` as a precaution.
- If you believe your key has been exposed, regenerate it immediately at https://aistudio.google.com/apikey.

### No External Dependencies at Runtime

The extension uses:
- No backend servers
- No third-party analytics or tracking
- No external CDNs or scripts
- No npm packages at runtime

Everything runs locally in your browser with a single outbound connection to the Gemini API when you explicitly trigger a fill.
