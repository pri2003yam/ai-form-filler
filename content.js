// WARNING: Never commit your Gemini API key to version control.
// The API key is stored in chrome.storage.local and must remain private.

/**
 * Finds the associated label text for a form field element.
 * Priority: <label for=id> → parent <label> → aria-label → preceding sibling/parent text (≤ 80 chars)
 * @param {HTMLElement} el
 * @returns {string}
 */
function findLabelText(el) {
  // 1. Look for a <label> element whose `for` attribute matches el.id
  if (el.id) {
    const labelFor = document.querySelector(`label[for="${el.id}"]`);
    if (labelFor) {
      const text = labelFor.textContent.trim();
      if (text) return text;
    }
  }

  // 2. Check if el is nested inside a <label> element (parent label)
  const parentLabel = el.closest('label');
  if (parentLabel) {
    // Get the label's text content excluding the input element's own text
    const clone = parentLabel.cloneNode(true);
    // Remove input elements from the clone to get only label text
    const inputs = clone.querySelectorAll('input, textarea, select, [contenteditable]');
    inputs.forEach(input => input.remove());
    const text = clone.textContent.trim();
    if (text) return text;
  }

  // 3. Check the aria-label attribute on the element
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim()) {
    return ariaLabel.trim();
  }

  // 4. Fall back to the nearest preceding sibling or parent element's text content (≤ 80 chars)
  // Try preceding siblings first
  let sibling = el.previousElementSibling;
  if (sibling) {
    const text = sibling.textContent.trim();
    if (text) return text.substring(0, 80);
  }

  // Try parent element's direct text (excluding the element itself)
  const parent = el.parentElement;
  if (parent) {
    let parentText = '';
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        parentText += node.textContent;
      } else if (node !== el && node.nodeType === Node.ELEMENT_NODE) {
        parentText += node.textContent;
      }
    }
    const trimmed = parentText.trim();
    if (trimmed) return trimmed.substring(0, 80);
  }

  return '';
}

/**
 * Collects contextual metadata for a single form field element.
 * @param {HTMLElement} el
 * @returns {FieldMeta}
 */
function collectFieldMeta(el) {
  const tag = el.tagName.toLowerCase();

  // Determine the type based on element kind
  let type;
  if (tag === 'input') {
    type = el.getAttribute('type') || 'text';
  } else if (tag === 'textarea' || tag === 'select') {
    type = tag;
  } else if (el.getAttribute('contenteditable') === 'true' || el.isContentEditable) {
    type = 'contenteditable';
  } else {
    type = tag;
  }

  // Collect options for select elements
  let options = [];
  if (tag === 'select') {
    options = Array.from(el.options).map(opt => opt.value);
  }

  // Collect nearby text from nearest preceding sibling or parent
  let nearbyText = '';
  const prevSibling = el.previousElementSibling;
  if (prevSibling) {
    nearbyText = prevSibling.textContent.trim().substring(0, 80);
  } else if (el.parentElement) {
    let parentText = '';
    for (const node of el.parentElement.childNodes) {
      if (node === el) break;
      if (node.nodeType === Node.TEXT_NODE) {
        parentText += node.textContent;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        parentText += node.textContent;
      }
    }
    nearbyText = parentText.trim().substring(0, 80);
  }

  return {
    fieldId: 'field_' + Math.random().toString(36).substr(2, 9),
    tag: tag,
    type: type,
    name: el.getAttribute('name') || '',
    id: el.getAttribute('id') || '',
    placeholder: el.getAttribute('placeholder') || '',
    label: findLabelText(el),
    ariaLabel: el.getAttribute('aria-label') || '',
    nearbyText: nearbyText,
    options: options
  };
}

/**
 * Applies a value to a form field using the native value setter trick
 * for framework compatibility (React/Vue/Angular controlled components).
 * Dispatches input, change, blur events in sequence.
 * @param {HTMLElement} el
 * @param {string} value
 */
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
    el.value = value; // fallback for non-standard elements
  }

  // Dispatch synthetic events that frameworks listen to
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
}

/**
 * Matches a value to a select element's options and sets it.
 * Pass 1: case-insensitive match on option.value
 * Pass 2: case-insensitive match on option.textContent.trim()
 * Dispatches input, change, blur events on match.
 * @param {HTMLSelectElement} selectEl
 * @param {string} value
 * @returns {boolean} true if matched and set, false if skipped
 */
function fillSelect(selectEl, value) {
  const normalizedValue = value.toLowerCase();

  // Pass 1: match against option.value (case-insensitive)
  for (const option of selectEl.options) {
    if (option.value.toLowerCase() === normalizedValue) {
      selectEl.value = option.value;
      selectEl.dispatchEvent(new Event('input', { bubbles: true }));
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      selectEl.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    }
  }

  // Pass 2: match against option.textContent (case-insensitive)
  for (const option of selectEl.options) {
    if (option.textContent.trim().toLowerCase() === normalizedValue) {
      selectEl.value = option.value;
      selectEl.dispatchEvent(new Event('input', { bubbles: true }));
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      selectEl.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    }
  }

  return false; // no match — skip this field
}

/**
 * Scans the DOM for all visible, enabled, fillable form fields.
 * Returns an array of FieldMeta objects. If no fields are found,
 * displays a 3-second notification and notifies the service worker.
 * @returns {FieldMeta[]}
 */
function scrapeFields() {
  const selector = [
    'input[type=text]',
    'input[type=email]',
    'input[type=tel]',
    'input[type=number]',
    'input[type=date]',
    'input[type=url]',
    'textarea',
    'select',
    '[contenteditable=true]',
    '[role=textbox]'
  ].join(', ');

  const elements = document.querySelectorAll(selector);

  // Also include input elements without a type attribute (they default to text)
  const inputsNoType = document.querySelectorAll('input:not([type])');

  // Combine both sets, avoiding duplicates
  const allElements = new Set([...elements, ...inputsNoType]);

  const fields = [];

  for (const el of allElements) {
    // Exclusion filters
    const style = getComputedStyle(el);
    if (style.display === 'none') continue;
    if (style.visibility === 'hidden') continue;
    if (el.type === 'hidden') continue;
    if (el.disabled === true) continue;
    if (el.readOnly === true) continue;

    fields.push(collectFieldMeta(el));
  }

  // If no fields found, display notification and notify service worker
  if (fields.length === 0) {
    // Display a 3-second notification
    const notification = document.createElement('div');
    notification.textContent = 'No fillable form fields detected on this page.';
    notification.style.cssText = [
      'position: fixed',
      'top: 16px',
      'right: 16px',
      'z-index: 2147483647',
      'background: #333',
      'color: #fff',
      'padding: 12px 20px',
      'border-radius: 8px',
      'font-size: 14px',
      'font-family: system-ui, sans-serif',
      'box-shadow: 0 4px 12px rgba(0,0,0,0.3)'
    ].join('; ');
    document.body.appendChild(notification);
    setTimeout(() => notification.remove(), 3000);

    // Notify the service worker
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ action: 'noFieldsFound' });
    }
  }

  return fields;
}

/**
 * Finds a DOM form field element by its field identifier (signature).
 * Matches by: name attribute, id attribute, or label text (case-insensitive).
 * @param {string} fieldIdentifier - The signature used as the mapping key
 * @returns {HTMLElement|null}
 */
function findFieldByIdentifier(fieldIdentifier) {
  if (!fieldIdentifier) return null;

  // Try matching by name attribute
  const byName = document.querySelector(`[name="${CSS.escape(fieldIdentifier)}"]`);
  if (byName) return byName;

  // Try matching by id attribute
  const byId = document.getElementById(fieldIdentifier);
  if (byId) return byId;

  // Try matching by label text (case-insensitive) — find label then its associated field
  const labels = document.querySelectorAll('label');
  for (const label of labels) {
    if (label.textContent.trim().toLowerCase() === fieldIdentifier.toLowerCase()) {
      // Check for `for` attribute pointing to a field
      if (label.htmlFor) {
        const target = document.getElementById(label.htmlFor);
        if (target) return target;
      }
      // Check for nested field inside the label
      const nested = label.querySelector('input, textarea, select, [contenteditable=true]');
      if (nested) return nested;
    }
  }

  return null;
}

/**
 * Injects the review modal into the page with proposed fill values.
 * Users can edit values, check/uncheck fields, then confirm or cancel.
 * On confirm: fills checked fields, sends fillConfirmed to service worker.
 * On cancel: removes modal without modifying the DOM.
 *
 * @param {Record<string, string|null>} mapping - { [fieldIdentifier]: proposedValue }
 */
function showReviewModal(mapping) {
  // Remove any existing modal
  const existing = document.getElementById('ai-form-filler-modal');
  if (existing) existing.remove();

  // Create backdrop overlay
  const backdrop = document.createElement('div');
  backdrop.id = 'ai-form-filler-modal';
  backdrop.style.cssText = [
    'position: fixed',
    'top: 0',
    'left: 0',
    'width: 100%',
    'height: 100%',
    'background: rgba(0, 0, 0, 0.5)',
    'z-index: 2147483647',
    'display: flex',
    'align-items: center',
    'justify-content: center',
    'font-family: system-ui, -apple-system, sans-serif',
    'font-size: 14px',
    'color: #333'
  ].join('; ');

  // Create modal container
  const modal = document.createElement('div');
  modal.style.cssText = [
    'background: #fff',
    'border-radius: 12px',
    'box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3)',
    'max-height: 80vh',
    'width: 90%',
    'max-width: 600px',
    'display: flex',
    'flex-direction: column',
    'overflow: hidden'
  ].join('; ');

  // Header
  const header = document.createElement('div');
  header.style.cssText = [
    'padding: 16px 20px',
    'border-bottom: 1px solid #e0e0e0',
    'font-size: 16px',
    'font-weight: 600',
    'color: #333',
    'flex-shrink: 0'
  ].join('; ');
  header.textContent = 'AI Form Filler - Review';

  // Scrollable body
  const body = document.createElement('div');
  body.style.cssText = [
    'padding: 12px 20px',
    'overflow-y: auto',
    'flex: 1'
  ].join('; ');

  // Build rows for each field in the mapping
  const rows = [];
  const entries = Object.entries(mapping);

  for (const [fieldId, value] of entries) {
    const isMissing = value === null || value === 'MISSING';

    const row = document.createElement('div');
    row.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 10px',
      'padding: 8px 10px',
      'margin-bottom: 6px',
      'border-radius: 6px',
      isMissing ? 'background: #fff3e0' : 'background: #f5f5f5'
    ].join('; ');

    // Checkbox
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !isMissing;
    checkbox.dataset.fieldId = fieldId;
    checkbox.style.cssText = [
      'width: 18px',
      'height: 18px',
      'flex-shrink: 0',
      'cursor: pointer'
    ].join('; ');

    // Label
    const label = document.createElement('span');
    label.style.cssText = [
      'min-width: 120px',
      'max-width: 160px',
      'font-size: 13px',
      'color: #555',
      'white-space: nowrap',
      'overflow: hidden',
      'text-overflow: ellipsis',
      'flex-shrink: 0'
    ].join('; ');
    label.textContent = fieldId;
    label.title = fieldId;

    // Editable input
    const input = document.createElement('input');
    input.type = 'text';
    input.value = isMissing ? '' : (value || '');
    input.placeholder = isMissing ? '(no value — enter manually)' : '';
    input.dataset.fieldId = fieldId;
    input.dataset.originalValue = value || '';
    input.style.cssText = [
      'flex: 1',
      'padding: 6px 10px',
      'border: 1px solid ' + (isMissing ? '#ff9800' : '#ccc'),
      'border-radius: 4px',
      'font-size: 13px',
      'outline: none',
      'min-width: 0'
    ].join('; ');

    row.appendChild(checkbox);
    row.appendChild(label);
    row.appendChild(input);
    body.appendChild(row);

    rows.push({ fieldId, checkbox, input, isMissing });
  }

  // Footer with buttons
  const footer = document.createElement('div');
  footer.style.cssText = [
    'padding: 14px 20px',
    'border-top: 1px solid #e0e0e0',
    'display: flex',
    'justify-content: flex-end',
    'gap: 10px',
    'flex-shrink: 0'
  ].join('; ');

  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.style.cssText = [
    'padding: 8px 18px',
    'border: 1px solid #ccc',
    'border-radius: 6px',
    'background: #fff',
    'color: #555',
    'cursor: pointer',
    'font-size: 14px'
  ].join('; ');

  const confirmBtn = document.createElement('button');
  confirmBtn.textContent = 'Confirm & Fill';
  confirmBtn.style.cssText = [
    'padding: 8px 18px',
    'border: none',
    'border-radius: 6px',
    'background: #4CAF50',
    'color: #fff',
    'cursor: pointer',
    'font-size: 14px',
    'font-weight: 500'
  ].join('; ');

  // Cancel handler — remove modal, no changes
  cancelBtn.addEventListener('click', () => {
    backdrop.remove();
  });

  // Confirm & Fill handler
  confirmBtn.addEventListener('click', () => {
    let filledCount = 0;
    let unfilledCount = 0;
    const confirmedMappings = {};
    const newProfileValues = {};

    for (const { fieldId, checkbox, input, isMissing } of rows) {
      if (!checkbox.checked) continue;

      const userValue = input.value;
      if (!userValue && userValue !== '0') {
        // Skip empty values
        continue;
      }

      try {
        const el = findFieldByIdentifier(fieldId);
        if (!el) {
          unfilledCount++;
          continue;
        }

        let filled = false;
        if (el.tagName.toLowerCase() === 'select') {
          filled = fillSelect(el, userValue);
        } else {
          fillField(el, userValue);
          filled = true;
        }

        if (filled) {
          filledCount++;
          // Apply green highlight for 1.5 seconds
          const prevBorder = el.style.border;
          el.style.border = '2px solid #4CAF50';
          setTimeout(() => {
            el.style.border = prevBorder;
          }, 1500);

          // Track the mapping (fieldId → fieldId as profileKey placeholder)
          confirmedMappings[fieldId] = fieldId;

          // If this was a MISSING field and user provided a value, save to profile
          if (isMissing && userValue.trim() !== '') {
            newProfileValues[fieldId] = userValue;
          }
        } else {
          unfilledCount++;
        }
      } catch (e) {
        unfilledCount++;
      }
    }

    // Remove the modal
    backdrop.remove();

    // Send fillConfirmed to service worker
    let hostname = '';
    try {
      hostname = window.location.hostname;
    } catch (e) {
      hostname = '';
    }

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({
        action: 'fillConfirmed',
        hostname: hostname,
        mappings: confirmedMappings,
        newProfileValues: newProfileValues
      });
    }

    // Display status notification for ≥ 3 seconds
    const totalChecked = filledCount + unfilledCount;
    const notification = document.createElement('div');
    notification.textContent = `Filled ${filledCount} of ${totalChecked} fields` +
      (unfilledCount > 0 ? ` (${unfilledCount} could not be filled)` : '');
    notification.style.cssText = [
      'position: fixed',
      'top: 16px',
      'right: 16px',
      'z-index: 2147483647',
      'background: #333',
      'color: #fff',
      'padding: 12px 20px',
      'border-radius: 8px',
      'font-size: 14px',
      'font-family: system-ui, sans-serif',
      'box-shadow: 0 4px 12px rgba(0,0,0,0.3)'
    ].join('; ');
    document.body.appendChild(notification);
    setTimeout(() => notification.remove(), 3000);
  });

  footer.appendChild(cancelBtn);
  footer.appendChild(confirmBtn);

  modal.appendChild(header);
  modal.appendChild(body);
  modal.appendChild(footer);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
}

// Export for Node.js testing (no-op in browser/extension context)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { findLabelText, collectFieldMeta, fillField, fillSelect, scrapeFields, showReviewModal, findFieldByIdentifier };
}

// Register chrome.runtime.onMessage listener for extension messaging
// Guard ensures this doesn't break Node.js testing environments
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'scrapeFields') {
      // Scrape form fields and send metadata back to the service worker
      const fields = scrapeFields();
      chrome.runtime.sendMessage({ action: 'fieldData', fields: fields, tabId: msg.tabId });
    } else if (msg.action === 'showReview') {
      // Inject the review modal with the AI-proposed mapping
      showReviewModal(msg.mapping);
    } else if (msg.action === 'fillError') {
      // Display an inline error notification (red/orange, 3+ seconds)
      const errorNotification = document.createElement('div');
      errorNotification.textContent = msg.error || 'An error occurred while filling the form.';
      errorNotification.style.cssText = [
        'position: fixed',
        'top: 16px',
        'right: 16px',
        'z-index: 2147483647',
        'background: #d32f2f',
        'color: #fff',
        'padding: 12px 20px',
        'border-radius: 8px',
        'font-size: 14px',
        'font-family: system-ui, sans-serif',
        'box-shadow: 0 4px 12px rgba(0,0,0,0.3)',
        'max-width: 400px',
        'word-wrap: break-word'
      ].join('; ');
      document.body.appendChild(errorNotification);
      setTimeout(() => errorNotification.remove(), 4000);
    }
  });
}
