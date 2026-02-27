/* ──────────────────────────────────────────────
   service_worker.js – orchestration, API calls, screenshot capture
   ────────────────────────────────────────────── */
import { OpenAIClient } from '../lib/openai_client.js';

/* ── inline storage helper (avoids double-import issues in SW) ── */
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

async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.sync.get(Object.keys(DEFAULTS), r => {
      if (chrome.runtime.lastError) {
        chrome.storage.local.get(Object.keys(DEFAULTS), res => resolve({ ...DEFAULTS, ...res }));
      } else {
        resolve({ ...DEFAULTS, ...r });
      }
    });
  });
}

/* ── rate limiter ── */
let lastReqTime = 0;
const MIN_INTERVAL_MS       = 2000;  // default gap between single requests
const BATCH_INTERVAL_MS     = 500;   // shorter gap for sequential batch queries

/* ── in-memory log buffer ── */
const logs = [];
function log(level, message, data) {
  const entry = { level, message, data: data || null, ts: new Date().toISOString() };
  logs.push(entry);
  if (logs.length > 300) logs.splice(0, logs.length - 300);
  console[level === 'error' ? 'error' : 'log'](`[QA-Agent] ${message}`, data ?? '');
}

/* ═══════════════════════════════════════════
   MESSAGE ROUTER
   ═══════════════════════════════════════════ */
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  switch (msg.action) {
    case 'queryAI':
      handleQuery(msg.payload, msg.batchMode || false)
        .then(r  => sendResponse(r))
        .catch(e => sendResponse({ error: e.message }));
      return true;  // async

    case 'captureScreenshot':
      captureScreenshot()
        .then(r  => sendResponse(r))
        .catch(e => sendResponse({ error: e.message }));
      return true;

    case 'getLogs':
      sendResponse({ logs: logs.slice(-100) });
      return false;

    default:
      return false;
  }
});

/* ═══════════════════════════════════════════
   AI QUERY
   ═══════════════════════════════════════════ */
async function handleQuery(payload, batchMode = false) {
  const interval = batchMode ? BATCH_INTERVAL_MS : MIN_INTERVAL_MS;
  const now = Date.now();
  const elapsed = now - lastReqTime;
  if (elapsed < interval) {
    // Wait the remaining time instead of throwing
    await new Promise(r => setTimeout(r, interval - elapsed));
  }
  lastReqTime = Date.now();

  const settings = await getSettings();
  if (!settings.apiKey) {
    throw new Error('API key not set. Open extension Options to configure it.');
  }

  // Truncate large snippets
  if (payload.page_text_snippet && payload.page_text_snippet.length > settings.maxPayloadChars) {
    payload.page_text_snippet = payload.page_text_snippet.substring(0, settings.maxPayloadChars) + '…';
  }

  log('info', 'Querying AI', {
    endpoint: settings.apiEndpoint,
    model: settings.model,
    questionLen: payload.question_text?.length,
    choices: payload.choices?.length,
    hasScreenshot: !!payload.screenshot
  });

  const client = new OpenAIClient(settings.apiKey, settings.apiEndpoint, settings.model);

  try {
    const result = await client.queryWithRetry(payload, settings.maxTokens);
    log('info', 'AI answered', { choice: result.selected_choice_id, confidence: result.confidence_0_to_1 });
    return { success: true, result };
  } catch (e) {
    log('error', 'AI query failed', { err: e.message });
    throw e;
  }
}

/* ═══════════════════════════════════════════
   SCREENSHOT
   ═══════════════════════════════════════════ */
async function captureScreenshot() {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(null, { format: 'png', quality: 80 });
    const base64  = dataUrl.replace(/^data:image\/png;base64,/, '');
    log('info', 'Screenshot captured', { bytes: base64.length });
    return { success: true, screenshot: base64 };
  } catch (e) {
    log('error', 'Screenshot failed', { err: e.message });
    throw e;
  }
}
