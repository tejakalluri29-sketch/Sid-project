/* ──────────────────────────────────────────────
   options.js – Settings page controller
   ────────────────────────────────────────────── */
'use strict';

const DEFAULTS = {
  apiKey: '',
  apiEndpoint: 'https://api.openai.com/v1/chat/completions',
  model: 'gpt-4o',
  safetyMode: true,
  autoClick: false,
  autoSubmit: false,
  screenshotDomains: {},
  maxTokens: 2000,
  maxPayloadChars: 8000
};

const fields = {
  apiKey:          document.getElementById('apiKey'),
  apiEndpoint:     document.getElementById('apiEndpoint'),
  model:           document.getElementById('model'),
  maxTokens:       document.getElementById('maxTokens'),
  maxPayloadChars: document.getElementById('maxPayloadChars'),
  safetyMode:      document.getElementById('safetyMode'),
  autoClick:       document.getElementById('autoClick'),
  autoSubmit:      document.getElementById('autoSubmit')
};

const $domainList   = document.getElementById('domain-list');
const $newDomain    = document.getElementById('new-domain');
const $addDomain    = document.getElementById('btn-add-domain');
const $save         = document.getElementById('btn-save');
const $saveStatus   = document.getElementById('save-status');

let screenshotDomains = {};

/* ── load ── */

async function load() {
  const stored = await get(Object.keys(DEFAULTS));
  const s = { ...DEFAULTS, ...stored };

  fields.apiKey.value          = s.apiKey;
  fields.apiEndpoint.value     = s.apiEndpoint;
  fields.model.value           = s.model;
  fields.maxTokens.value       = s.maxTokens;
  fields.maxPayloadChars.value = s.maxPayloadChars;
  fields.safetyMode.checked    = s.safetyMode;
  fields.autoClick.checked     = s.autoClick;
  fields.autoSubmit.checked    = s.autoSubmit;

  screenshotDomains = s.screenshotDomains || {};
  renderDomains();
}

/* ── save ── */

$save.addEventListener('click', async () => {
  const data = {
    apiKey:           fields.apiKey.value.trim(),
    apiEndpoint:      fields.apiEndpoint.value.trim() || DEFAULTS.apiEndpoint,
    model:            fields.model.value.trim()       || DEFAULTS.model,
    maxTokens:        parseInt(fields.maxTokens.value, 10) || DEFAULTS.maxTokens,
    maxPayloadChars:  parseInt(fields.maxPayloadChars.value, 10) || DEFAULTS.maxPayloadChars,
    safetyMode:       fields.safetyMode.checked,
    autoClick:        fields.autoClick.checked,
    autoSubmit:       fields.autoSubmit.checked,
    screenshotDomains
  };
  await set(data);
  $saveStatus.textContent = 'Saved!';
  setTimeout(() => { $saveStatus.textContent = ''; }, 2000);
});

/* ── domain list ── */

function renderDomains() {
  $domainList.innerHTML = '';
  for (const d of Object.keys(screenshotDomains)) {
    const row = document.createElement('div');
    row.className = 'domain-row';
    row.innerHTML = `<span>${d}</span><button data-domain="${d}" title="Remove">&times;</button>`;
    row.querySelector('button').addEventListener('click', () => {
      delete screenshotDomains[d];
      renderDomains();
    });
    $domainList.appendChild(row);
  }
}

$addDomain.addEventListener('click', () => {
  const d = $newDomain.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!d) return;
  screenshotDomains[d] = true;
  $newDomain.value = '';
  renderDomains();
});

/* ── storage helpers ── */

function get(keys) {
  return new Promise(resolve => {
    chrome.storage.sync.get(keys, r => {
      if (chrome.runtime.lastError) chrome.storage.local.get(keys, resolve);
      else resolve(r);
    });
  });
}

function set(items) {
  return new Promise(resolve => {
    chrome.storage.sync.set(items, () => {
      if (chrome.runtime.lastError) chrome.storage.local.set(items, resolve);
      else resolve();
    });
  });
}

/* ── init ── */
load();
