// WARNING: Never commit your Gemini API key to version control.
// The API key is stored in chrome.storage.local and must remain private.

/**
 * Derives a stable field signature from metadata.
 * Priority: name attribute → id attribute → label (trimmed, lowercased) → null.
 * @param {object} field - A FieldMeta object with name, id, and label properties
 * @returns {string|null} The derived signature or null if no identifier exists
 */
function deriveFieldSignature(field) {
  if (field.name && typeof field.name === 'string' && field.name.trim() !== '') {
    return field.name;
  }
  if (field.id && typeof field.id === 'string' && field.id.trim() !== '') {
    return field.id;
  }
  if (field.label && typeof field.label === 'string' && field.label.trim() !== '') {
    return field.label.trim().toLowerCase();
  }
  return null;
}

/**
 * Constructs the prompt string sent to Gemini for form-field-to-profile mapping.
 * @param {object[]} fields - Array of FieldMeta objects
 * @param {object} profile - User's full profile object
 * @returns {string} The complete prompt string
 */
function buildPrompt(fields, profile) {
  const fieldDescriptions = fields.map(field => {
    const parts = [];
    if (field.name) parts.push(`name="${field.name}"`);
    if (field.id) parts.push(`id="${field.id}"`);
    if (field.type) parts.push(`type="${field.type}"`);
    if (field.placeholder) parts.push(`placeholder="${field.placeholder}"`);
    if (field.label) parts.push(`label="${field.label}"`);
    if (field.ariaLabel) parts.push(`aria-label="${field.ariaLabel}"`);
    if (field.nearbyText) parts.push(`nearby text: "${field.nearbyText}"`);
    if (field.options && field.options.length > 0) {
      parts.push(`options: [${field.options.join(', ')}]`);
    }
    return `- Field: ${parts.join(', ')}`;
  });

  return `You are a form-filling assistant. Given a list of form fields and a user profile,
return a JSON object mapping each field's identifier (use name if available, else id,
else label) to the best matching profile value.

Rules:
- Return ONLY valid JSON, no explanation
- Use null for fields that have no suitable profile data
- For select fields, pick the option value that best matches
- Match intelligently (e.g., "fname" → firstName, "dob" → dateOfBirth)

Form fields:
${fieldDescriptions.join('\n')}

User profile:
${JSON.stringify(profile, null, 2)}

Return JSON mapping field identifiers to values:`;
}

/**
 * Parses the Gemini API response, extracting text and stripping markdown fences.
 * @param {object} response - The parsed JSON body from the Gemini API
 * @returns {object|null} Parsed JSON object or null if unparseable
 */
function parseGeminiResponse(response) {
  try {
    // Extract text from the Gemini response structure
    const text = response.candidates[0].content.parts[0].text;

    // Strip leading markdown code fences (```json or ```) and trailing ```
    const cleaned = text.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();

    return JSON.parse(cleaned);
  } catch (e) {
    return null;
  }
}

/**
 * Safely retrieves a value from a chrome.storage.local result object.
 * Returns the default when the value is undefined, null, or a different type than the default.
 * @param {object} result - The result object from chrome.storage.local.get()
 * @param {string} key - The key to look up in the result
 * @param {*} defaultValue - The fallback value (also determines expected type)
 * @returns {*} The stored value if valid, otherwise defaultValue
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

/**
 * Resolves cached site memory against the current profile.
 * For each {signature → profileKey} pair in siteMemory, looks up profile[profileKey].
 * Entries where the profileKey does not exist in the profile (or is undefined) are
 * excluded from the result — those fields need fresh API mapping.
 *
 * @param {Object<string, string>} siteMemory - { [fieldSignature]: profileKey }
 * @param {Object} profile - The user's current profile object
 * @returns {Object<string, string>} - { [fieldSignature]: resolvedValue }
 */
function resolveSiteMemory(siteMemory, profile) {
  const resolved = {};
  for (const [signature, profileKey] of Object.entries(siteMemory)) {
    if (profileKey in profile && profile[profileKey] !== undefined) {
      resolved[signature] = profile[profileKey];
    }
  }
  return resolved;
}

/**
 * Calls the Gemini REST API with field metadata and user profile.
 * Builds a prompt, POSTs to the Gemini endpoint, and parses the response.
 * Retries once on parse failure. Returns { data } on success or { error } on failure.
 *
 * @param {string} apiKey - The user's Gemini API key
 * @param {object[]} fields - Array of FieldMeta objects for unmatched fields
 * @param {object} profile - The user's current profile object
 * @returns {Promise<{data: object}|{error: string}>}
 */
async function callGemini(apiKey, fields, profile) {
  const prompt = buildPrompt(fields, profile);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`;
  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.1 }
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body,
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      return { error: 'The AI request timed out. Please try again.' };
    }
    return { error: 'Could not reach the Gemini API. Check your internet connection.' };
  }

  clearTimeout(timeoutId);

  if (response.status === 429) {
    return { error: 'Gemini API rate limit reached. Please wait a moment and try again.' };
  }

  if (!response.ok) {
    return { error: 'Could not reach the Gemini API. Check your internet connection.' };
  }

  let responseJson;
  try {
    responseJson = await response.json();
  } catch (e) {
    return { error: 'Could not interpret the AI response. Please try again.' };
  }

  // First parse attempt
  const parsed = parseGeminiResponse(responseJson);
  if (parsed) {
    return { data: parsed };
  }

  // Retry once on parse failure
  const retryController = new AbortController();
  const retryTimeoutId = setTimeout(() => retryController.abort(), 30000);

  let retryResponse;
  try {
    retryResponse = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body,
      signal: retryController.signal
    });
  } catch (err) {
    clearTimeout(retryTimeoutId);
    if (err.name === 'AbortError') {
      return { error: 'The AI request timed out. Please try again.' };
    }
    return { error: 'Could not reach the Gemini API. Check your internet connection.' };
  }

  clearTimeout(retryTimeoutId);

  if (retryResponse.status === 429) {
    return { error: 'Gemini API rate limit reached. Please wait a moment and try again.' };
  }

  if (!retryResponse.ok) {
    return { error: 'Could not reach the Gemini API. Check your internet connection.' };
  }

  let retryJson;
  try {
    retryJson = await retryResponse.json();
  } catch (e) {
    return { error: 'Could not interpret the AI response. Please try again.' };
  }

  const retryParsed = parseGeminiResponse(retryJson);
  if (retryParsed) {
    return { data: retryParsed };
  }

  return { error: 'Could not interpret the AI response. Please try again.' };
}

/**
 * Merges AI results into site memory and persists to chrome.storage.local.
 * Preserves existing mappings for the given hostname that aren't being overwritten,
 * and leaves other hostnames' data completely unchanged.
 *
 * @param {string} hostname - The page hostname (e.g., "jobs.example.com")
 * @param {Record<string, string>} fieldToProfileKey - { [fieldSignature]: profileKey }
 */
async function saveSiteMemory(hostname, fieldToProfileKey) {
  const result = await chrome.storage.local.get('siteMemory');
  const siteMemory = (result.siteMemory && typeof result.siteMemory === 'object') ? result.siteMemory : {};

  // Merge new mappings into existing hostname entry, preserving unmapped fields
  siteMemory[hostname] = Object.assign({}, siteMemory[hostname] || {}, fieldToProfileKey);

  await chrome.storage.local.set({ siteMemory });
}

/**
 * Sends a status update message to the popup.
 * @param {string} phase - The current phase identifier
 * @param {string} message - Human-readable status message
 */
function sendStatusToPopup(phase, message) {
  try {
    chrome.runtime.sendMessage({ action: 'statusUpdate', phase, message });
  } catch (e) {
    // Popup may be closed — ignore messaging errors
  }
}

/**
 * Sends an error to both the content script (on the given tab) and the popup.
 * @param {number} tabId - The tab to notify
 * @param {string} errorMessage - The error string to send
 */
function sendError(tabId, errorMessage) {
  try {
    chrome.tabs.sendMessage(tabId, { action: 'fillError', error: errorMessage });
  } catch (e) {
    // Tab may be closed — ignore
  }
  sendStatusToPopup('error', errorMessage);
}

/**
 * Central message router — handles all incoming messages from popup and content script.
 * Only registers when running in the Chrome extension context.
 */
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'startFill') {
    // From popup: initiate the fill flow
    const tabId = msg.tabId;
    try {
      sendStatusToPopup('scanning', 'Scanning fields…');
      chrome.tabs.sendMessage(tabId, { action: 'scrapeFields' });
    } catch (e) {
      sendStatusToPopup('error', 'Could not communicate with the page. Try refreshing.');
    }
    return true;
  }

  if (msg.action === 'fieldData') {
    // From content script: field metadata has arrived, run the fill pipeline
    const fields = msg.fields || [];
    const tabId = msg.tabId || (sender && sender.tab && sender.tab.id);

    (async () => {
      try {
        sendStatusToPopup('consulting', 'Consulting AI…');

        // Load profile, siteMemory, and API key from storage
        const result = await chrome.storage.local.get(['profile', 'siteMemory', 'geminiApiKey']);
        const profile = safeGet(result, 'profile', {});
        const allSiteMemory = safeGet(result, 'siteMemory', {});
        const apiKey = safeGet(result, 'geminiApiKey', '');

        // Check for missing API key
        if (!apiKey || apiKey.trim() === '') {
          sendError(tabId, 'Please configure your Gemini API key in the extension popup.');
          return;
        }

        // Derive the hostname from the sender's tab URL
        let hostname = '';
        if (sender && sender.tab && sender.tab.url) {
          try {
            hostname = new URL(sender.tab.url).hostname;
          } catch (e) {
            hostname = '';
          }
        }

        // Get site memory for this hostname
        const siteMemoryForHost = (hostname && allSiteMemory[hostname]) ? allSiteMemory[hostname] : {};

        // Resolve cached mappings from site memory
        const resolvedFromMemory = resolveSiteMemory(siteMemoryForHost, profile);

        // Determine which fields are unmatched (not resolved from memory)
        const unmatchedFields = fields.filter(field => {
          const sig = deriveFieldSignature(field);
          return sig === null || !(sig in resolvedFromMemory);
        });

        let aiMapping = {};

        // Call Gemini for unmatched fields if any exist
        if (unmatchedFields.length > 0) {
          const geminiResult = await callGemini(apiKey, unmatchedFields, profile);

          if (geminiResult.error) {
            sendError(tabId, geminiResult.error);
            return;
          }

          aiMapping = geminiResult.data || {};
        }

        // Merge resolved (from memory) + AI results into final mapping
        const finalMapping = {};

        // Add memory-resolved values
        for (const [sig, value] of Object.entries(resolvedFromMemory)) {
          finalMapping[sig] = value;
        }

        // Add AI-mapped values (these are field identifier → value)
        for (const [key, value] of Object.entries(aiMapping)) {
          finalMapping[key] = value;
        }

        // Send the review mapping to the content script
        chrome.tabs.sendMessage(tabId, { action: 'showReview', mapping: finalMapping });
        sendStatusToPopup('ready', 'Ready for review');
      } catch (e) {
        sendError(tabId, 'An unexpected error occurred. Please try again.');
      }
    })();

    return true;
  }

  if (msg.action === 'fillConfirmed') {
    // From content script: user confirmed the fill
    const { hostname, mappings, newProfileValues } = msg;

    (async () => {
      try {
        // Save field-to-profileKey mappings for this hostname
        if (hostname && mappings && typeof mappings === 'object') {
          await saveSiteMemory(hostname, mappings);
        }

        // Merge new profile values if any were provided
        if (newProfileValues && typeof newProfileValues === 'object' && Object.keys(newProfileValues).length > 0) {
          const result = await chrome.storage.local.get('profile');
          const profile = safeGet(result, 'profile', {});
          const updatedProfile = Object.assign({}, profile, newProfileValues);
          await chrome.storage.local.set({ profile: updatedProfile });
        }
      } catch (e) {
        // Log error but don't crash — fill already happened visually
      }
    })();

    return true;
  }

  // Unknown action — no handling needed
  return false;
});
} // end chrome.runtime.onMessage guard

// Export for Node.js testing (no-op in browser/extension context)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { deriveFieldSignature, buildPrompt, parseGeminiResponse, safeGet, resolveSiteMemory };
}
