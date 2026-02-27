/* ──────────────────────────────────────────────
   storage.js – chrome.storage wrapper with sync→local fallback
   ────────────────────────────────────────────── */

export const DEFAULTS = {
  apiKey: '',
  apiEndpoint: 'https://api.openai.com/v1/chat/completions',
  model: 'gpt-4o',
  safetyMode: true,
  autoClick: false,
  autoSubmit: false,
  screenshotDomains: {},   // { "example.com": true }
  maxTokens: 2000,
  maxPayloadChars: 8000
};

export const Storage = {
  /** Read keys from chrome.storage.sync (falls back to local). */
  async get(keys) {
    return new Promise(resolve => {
      chrome.storage.sync.get(keys, result => {
        if (chrome.runtime.lastError) {
          chrome.storage.local.get(keys, resolve);
        } else {
          resolve(result);
        }
      });
    });
  },

  /** Write items to chrome.storage.sync (falls back to local). */
  async set(items) {
    return new Promise(resolve => {
      chrome.storage.sync.set(items, () => {
        if (chrome.runtime.lastError) {
          chrome.storage.local.set(items, resolve);
        } else {
          resolve();
        }
      });
    });
  },

  /** Return full settings object, with defaults filled in. */
  async getSettings() {
    const stored = await this.get(Object.keys(DEFAULTS));
    return { ...DEFAULTS, ...stored };
  },

  /** Persist one or more settings. */
  async saveSettings(partial) {
    await this.set(partial);
  }
};
