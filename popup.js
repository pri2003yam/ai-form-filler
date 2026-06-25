// WARNING: Never commit your Gemini API key to version control.
// The API key is stored in chrome.storage.local and must remain private.

/**
 * Validates an API key value.
 * Returns true if the value (after trimming) contains at least one non-whitespace character.
 * Returns false for empty, null, undefined, or whitespace-only strings.
 * @param {*} value - The API key value to validate
 * @returns {boolean}
 */
function validateApiKey(value) {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value !== 'string') {
    return false;
  }
  return value.trim().length > 0;
}

/**
 * Masks an API key for display.
 * Returns a string of length N where the last min(4, N) characters are shown as-is
 * and all preceding characters are replaced by asterisks.
 * @param {string} key - A non-empty API key string
 * @returns {string} The masked key string
 */
function maskApiKey(key) {
  const n = key.length;
  const visibleCount = Math.min(4, n);
  const maskedCount = n - visibleCount;
  return '*'.repeat(maskedCount) + key.slice(maskedCount);
}

/**
 * Validates whether a custom field can be added to the profile.
 * Returns false (reject) if existingCount >= 50, key length > 50, or value length > 500.
 * Returns true otherwise.
 * @param {string} key - The custom field key
 * @param {string} value - The custom field value
 * @param {number} existingCount - The current number of custom fields in the profile
 * @returns {boolean}
 */
function validateCustomField(key, value, existingCount) {
  if (existingCount >= 50) {
    return false;
  }
  if (key.length > 50) {
    return false;
  }
  if (value.length > 500) {
    return false;
  }
  return true;
}

/**
 * Saves the API key from the input field to chrome.storage.local.
 * Validates the key before saving; shows an inline error if invalid.
 * On success, updates the masked display and clears the input.
 */
async function saveApiKey() {
  const input = document.getElementById('apiKeyInput');
  const validationMsg = document.getElementById('apiKeyValidation');
  const raw = input.value;
  const trimmed = raw.trim();

  if (!validateApiKey(trimmed)) {
    validationMsg.textContent = 'A non-empty API key is required';
    validationMsg.hidden = false;
    return;
  }

  // Valid key — persist to storage
  validationMsg.hidden = true;
  validationMsg.textContent = '';

  await chrome.storage.local.set({ geminiApiKey: trimmed });

  // Update display with masked key
  displayApiKey(trimmed);

  // Clear the input field
  input.value = '';
}

/**
 * Displays a masked version of the API key.
 * If called with a key, renders it immediately.
 * If called without arguments, loads the key from storage first.
 * @param {string} [key] - The API key to display (optional; loads from storage if omitted)
 */
async function displayApiKey(key) {
  const display = document.getElementById('apiKeyDisplay');

  if (key === undefined) {
    // Load from storage
    const result = await chrome.storage.local.get('geminiApiKey');
    key = result.geminiApiKey;
  }

  if (key && typeof key === 'string' && key.trim().length > 0) {
    display.textContent = 'Key saved: ' + maskApiKey(key);
  } else {
    display.textContent = '';
  }
}

/**
 * Loads site memory from chrome.storage.local and renders the domain list.
 * Displays each domain with the count of cached field mappings and a "Clear" button.
 * Shows an empty-state message when no entries exist.
 */
async function loadSiteMemory() {
  const container = document.getElementById('siteMemoryList');
  const result = await chrome.storage.local.get('siteMemory');
  const siteMemory = result.siteMemory || {};

  const domains = Object.keys(siteMemory);

  if (domains.length === 0) {
    container.innerHTML = '<p class="empty-state">No saved site memory</p>';
    return;
  }

  container.innerHTML = '';
  for (const domain of domains) {
    const mappings = siteMemory[domain] || {};
    const count = Object.keys(mappings).length;

    const item = document.createElement('div');
    item.className = 'site-memory-item';

    const info = document.createElement('span');
    info.textContent = `${domain} (${count} mapping${count !== 1 ? 's' : ''})`;

    const clearBtn = document.createElement('button');
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', () => clearSiteMemory(domain));

    item.appendChild(info);
    item.appendChild(clearBtn);
    container.appendChild(item);
  }
}

/**
 * Clears site memory for a single domain or all domains.
 * If domain is null, clears all entries. Otherwise removes only that domain's key.
 * Re-renders the list immediately after clearing.
 * @param {string|null} domain - The domain to clear, or null to clear all
 */
async function clearSiteMemory(domain) {
  const result = await chrome.storage.local.get('siteMemory');
  let siteMemory = result.siteMemory || {};

  if (domain === null) {
    siteMemory = {};
  } else {
    delete siteMemory[domain];
  }

  await chrome.storage.local.set({ siteMemory });
  await loadSiteMemory();
}

/** List of URL prefixes where content scripts cannot be injected */
const RESTRICTED_URL_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'about:',
  'edge://',
  'brave://'
];

/**
 * Checks if a URL belongs to a restricted page where content scripts cannot run.
 * @param {string} url - The URL to check
 * @returns {boolean} true if the page is restricted
 */
function isRestrictedPage(url) {
  if (!url) return true;
  return RESTRICTED_URL_PREFIXES.some(prefix => url.startsWith(prefix));
}

/**
 * Triggers the fill action on the active tab.
 * Detects restricted pages, disables the button during operation,
 * and displays sequential status messages.
 */
async function triggerFill() {
  const fillBtn = document.getElementById('fillBtn');
  const fillStatus = document.getElementById('fillStatus');

  // Get the currently active tab
  let tabs;
  try {
    tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (err) {
    fillStatus.textContent = 'Could not determine the active tab.';
    fillStatus.className = 'status-message error';
    fillStatus.hidden = false;
    return;
  }

  const tab = tabs && tabs[0];
  if (!tab) {
    fillStatus.textContent = 'No active tab found.';
    fillStatus.className = 'status-message error';
    fillStatus.hidden = false;
    return;
  }

  // Check for restricted pages
  if (isRestrictedPage(tab.url)) {
    fillStatus.textContent = 'Form filling is not available on this page.';
    fillStatus.className = 'status-message error';
    fillStatus.hidden = false;
    return;
  }

  // Disable button to prevent concurrent triggers
  fillBtn.disabled = true;

  // Show initial status
  fillStatus.textContent = 'Scanning fields…';
  fillStatus.className = 'status-message';
  fillStatus.hidden = false;

  // Send startFill message to service worker
  try {
    const response = await chrome.runtime.sendMessage({ action: 'startFill', tabId: tab.id });
    if (response && response.error) {
      fillStatus.textContent = response.error;
      fillStatus.className = 'status-message error';
      fillStatus.hidden = false;
      fillBtn.disabled = false;
    }
  } catch (err) {
    fillStatus.textContent = err.message || 'An error occurred while filling the form.';
    fillStatus.className = 'status-message error';
    fillStatus.hidden = false;
    fillBtn.disabled = false;
  }
}

/**
 * Listener for messages from the service worker (status updates and errors).
 * Updates the fill status display in the popup as phases progress.
 */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fillBtn = document.getElementById('fillBtn');
  const fillStatus = document.getElementById('fillStatus');

  if (!fillBtn || !fillStatus) return;

  if (msg.action === 'statusUpdate') {
    fillStatus.textContent = msg.message || msg.phase || '';
    fillStatus.className = 'status-message';
    fillStatus.hidden = false;

    // Re-enable button on terminal status
    if (msg.phase === 'Ready for review' || msg.message === 'Ready for review') {
      fillBtn.disabled = false;
    }
  }

  if (msg.action === 'fillError') {
    fillStatus.textContent = msg.error || 'An error occurred during form filling.';
    fillStatus.className = 'status-message error';
    fillStatus.hidden = false;
    fillBtn.disabled = false;
  }
});

/**
 * Initializes the popup: loads saved state and binds all event handlers.
 * Called on DOMContentLoaded.
 */
function init() {
  // Load saved state into the UI
  loadProfile();
  loadSiteMemory();
  displayApiKey();

  // Bind "Get Gemini API Key" → open API key page in a new tab
  const getApiKeyBtn = document.getElementById('getApiKeyBtn');
  if (getApiKeyBtn) {
    getApiKeyBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: 'https://aistudio.google.com/apikey' });
    });
  }

  // Bind "Save" API key button → saveApiKey()
  const saveApiKeyBtn = document.getElementById('saveApiKeyBtn');
  if (saveApiKeyBtn) {
    saveApiKeyBtn.addEventListener('click', saveApiKey);
  }

  // Bind "Save Profile" button → saveProfile()
  const saveProfileBtn = document.getElementById('saveProfileBtn');
  if (saveProfileBtn) {
    saveProfileBtn.addEventListener('click', saveProfile);
  }

  // Bind "Fill This Form" button → triggerFill()
  const fillBtn = document.getElementById('fillBtn');
  if (fillBtn) {
    fillBtn.addEventListener('click', triggerFill);
  }

  // Bind "Clear All" site memory button → clearSiteMemory(null)
  const clearAllBtn = document.getElementById('clearAllSiteMemoryBtn');
  if (clearAllBtn) {
    clearAllBtn.addEventListener('click', () => clearSiteMemory(null));
  }

  // Bind "Add Custom Field" button with 50-pair limit
  const addCustomFieldBtn = document.getElementById('addCustomFieldBtn');
  if (addCustomFieldBtn) {
    addCustomFieldBtn.addEventListener('click', () => {
      const existingRows = document.querySelectorAll('#customFieldsContainer .custom-field-row');
      if (existingRows.length >= 50) {
        alert('Maximum of 50 custom fields reached.');
        return;
      }
      addCustomFieldRow('', '');
    });
  }
}

// Initialize popup when DOM is ready
document.addEventListener('DOMContentLoaded', init);

/**
 * Safely retrieves a value from a storage result object.
 * Returns the default when the value is undefined, null, or a different type than the default.
 * @param {object} result - The result object from chrome.storage.local.get()
 * @param {string} key - The key to look up
 * @param {*} defaultValue - The fallback value (also determines expected type)
 * @returns {*}
 */
function safeGet(result, key, defaultValue) {
  const val = result[key];
  if (val === undefined || val === null) {
    return defaultValue;
  }
  if (typeof val !== typeof defaultValue) {
    return defaultValue;
  }
  return val;
}

/** The 18 default profile field keys */
const PROFILE_FIELDS = [
  'fullName', 'firstName', 'lastName', 'email', 'phone',
  'addressLine1', 'addressLine2', 'city', 'state', 'postalCode',
  'country', 'dateOfBirth', 'gender', 'linkedinUrl', 'githubUrl',
  'website', 'company', 'jobTitle'
];

/**
 * Creates and appends a custom field row to the custom fields container.
 * @param {string} key - The custom field key
 * @param {string} value - The custom field value
 */
function addCustomFieldRow(key, value) {
  const container = document.getElementById('customFieldsContainer');
  const row = document.createElement('div');
  row.className = 'custom-field-row';

  const keyInput = document.createElement('input');
  keyInput.type = 'text';
  keyInput.className = 'custom-field-key';
  keyInput.placeholder = 'Key';
  keyInput.maxLength = 50;
  keyInput.value = key || '';

  const valueInput = document.createElement('input');
  valueInput.type = 'text';
  valueInput.className = 'custom-field-value';
  valueInput.placeholder = 'Value';
  valueInput.maxLength = 500;
  valueInput.value = value || '';

  const removeBtn = document.createElement('button');
  removeBtn.className = 'remove-custom-field-btn';
  removeBtn.textContent = '✕';
  removeBtn.addEventListener('click', () => {
    row.remove();
  });

  row.appendChild(keyInput);
  row.appendChild(valueInput);
  row.appendChild(removeBtn);
  container.appendChild(row);
}

/**
 * Loads the user's profile from chrome.storage.local and populates the popup form.
 * Reads `profile` from storage (defaulting to {}) and fills all 18 default input fields.
 * Renders custom field rows for any customFields entries.
 */
async function loadProfile() {
  const result = await chrome.storage.local.get('profile');
  const profile = safeGet(result, 'profile', {});

  // Populate the 18 default profile fields
  for (const field of PROFILE_FIELDS) {
    const input = document.getElementById('profile-' + field);
    if (input) {
      input.value = (profile[field] !== undefined && profile[field] !== null) ? profile[field] : '';
    }
  }

  // Render custom field rows
  const container = document.getElementById('customFieldsContainer');
  container.innerHTML = '';

  const customFields = (profile.customFields && typeof profile.customFields === 'object')
    ? profile.customFields
    : {};

  for (const [key, value] of Object.entries(customFields)) {
    addCustomFieldRow(key, value);
  }
}

/**
 * Collects all profile data from the popup form and saves to chrome.storage.local.
 * Validates custom fields before persisting. Shows a success toast (≥ 3s) on success,
 * or an inline error on storage failure while preserving user-entered data.
 */
async function saveProfile() {
  const statusEl = document.getElementById('profileStatus');

  // Collect all 18 default fields
  const profile = {};
  for (const field of PROFILE_FIELDS) {
    const input = document.getElementById('profile-' + field);
    profile[field] = input ? input.value : '';
  }

  // Collect custom fields from the container
  const customFields = {};
  const rows = document.querySelectorAll('#customFieldsContainer .custom-field-row');
  let count = 0;

  for (const row of rows) {
    const keyInput = row.querySelector('.custom-field-key');
    const valueInput = row.querySelector('.custom-field-value');
    const key = keyInput ? keyInput.value.trim() : '';
    const value = valueInput ? valueInput.value : '';

    // Skip empty key rows
    if (key === '') {
      continue;
    }

    // Validate each custom field
    if (!validateCustomField(key, value, count)) {
      statusEl.textContent = 'Custom field validation failed: check key length (≤50), value length (≤500), and max 50 fields.';
      statusEl.className = 'status-message error';
      statusEl.hidden = false;
      return;
    }

    customFields[key] = value;
    count++;
  }

  profile.customFields = customFields;

  // Write to chrome.storage.local
  try {
    await chrome.storage.local.set({ profile });

    // Show success toast for at least 3 seconds
    statusEl.textContent = 'Profile saved successfully!';
    statusEl.className = 'status-message success';
    statusEl.hidden = false;

    setTimeout(() => {
      statusEl.hidden = true;
      statusEl.textContent = '';
    }, 3000);
  } catch (err) {
    // On failure: show error, preserve entered data (don't clear inputs)
    statusEl.textContent = 'Could not save data. Please try again.';
    statusEl.className = 'status-message error';
    statusEl.hidden = false;
  }
}

// Export for Node.js testing (no-op in browser/extension context)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { validateApiKey, maskApiKey, validateCustomField, safeGet, PROFILE_FIELDS, isRestrictedPage, RESTRICTED_URL_PREFIXES };
}
