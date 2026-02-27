/* ──────────────────────────────────────────────
   popup.js – Popup controller
   ────────────────────────────────────────────── */
'use strict';

/* ── DOM refs ── */
const $extract    = document.getElementById('btn-extract');
const $answer     = document.getElementById('btn-answer');
const $retry      = document.getElementById('btn-retry');
const $options    = document.getElementById('btn-options');
const $copyDebug  = document.getElementById('btn-copy-debug');
const $status     = document.getElementById('status');
const $banner     = document.getElementById('safety-banner');
const $bannerMsg  = document.getElementById('safety-msg');
const $resultCard = document.getElementById('result-card');
const $togScreenshot = document.getElementById('tog-screenshot');
const $togAutoclick  = document.getElementById('tog-autoclick');
const $togAutosubmit = document.getElementById('tog-autosubmit');
const $debugPayload  = document.getElementById('debug-payload');
const $debugLogs     = document.getElementById('debug-logs');

/* ── state ── */
let currentPayload = null;
let currentResult  = null;
let activeTabId    = null;

/* ── helpers ── */

function status(msg, isError) {
  $status.textContent = msg;
  $status.className   = 'status' + (isError ? ' error' : '');
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function sendToContent(tabId, message) {
  return chrome.tabs.sendMessage(tabId, message);
}

async function sendToBackground(message) {
  return chrome.runtime.sendMessage(message);
}

function domainOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

/* ── init ── */

(async () => {
  const tab = await getActiveTab();
  if (!tab) { status('No active tab', true); return; }
  activeTabId = tab.id;

  // Load settings into toggles
  const settings = await loadSettings();
  $togAutoclick.checked  = settings.autoClick;
  $togAutosubmit.checked = settings.autoSubmit;

  const domain = domainOf(tab.url);
  $togScreenshot.checked = !!(settings.screenshotDomains || {})[domain];

  // Run safety check if safetyMode is on
  if (settings.safetyMode) {
    try {
      const safety = await sendToContent(activeTabId, { action: 'checkSafety' });
      if (safety && !safety.safe) {
        $banner.classList.remove('hidden');
        $bannerMsg.textContent = safety.allWarnings.join(' | ');
        $extract.disabled = true;
        status('Blocked: proctored / sensitive page detected.', true);
        return;
      }
    } catch (e) {
      // Content script might not be injected yet – inject it
      await injectContentScript(activeTabId);
      // Re-check
      try {
        const safety = await sendToContent(activeTabId, { action: 'checkSafety' });
        if (safety && !safety.safe) {
          $banner.classList.remove('hidden');
          $bannerMsg.textContent = safety.allWarnings.join(' | ');
          $extract.disabled = true;
          status('Blocked: proctored / sensitive page detected.', true);
          return;
        }
      } catch (_) {
        status('Could not communicate with page.', true);
      }
    }
  }

  status('Ready – click "Extract Question" to begin.');
})();

async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/content_script.js']
    });
  } catch (_) { /* may already be injected */ }
}

async function loadSettings() {
  return new Promise(resolve => {
    const keys = ['apiKey','apiEndpoint','model','safetyMode','autoClick',
                  'autoSubmit','screenshotDomains','maxTokens','maxPayloadChars'];
    const defaults = {
      apiKey:'', apiEndpoint:'https://api.openai.com/v1/chat/completions',
      model:'gpt-4o', safetyMode:true, autoClick:false, autoSubmit:false,
      screenshotDomains:{}, maxTokens:2000, maxPayloadChars:8000
    };
    chrome.storage.sync.get(keys, r => {
      if (chrome.runtime.lastError) {
        chrome.storage.local.get(keys, res => resolve({ ...defaults, ...res }));
      } else {
        resolve({ ...defaults, ...r });
      }
    });
  });
}

/* ── toggle persistence ── */

$togAutoclick.addEventListener('change', () => {
  chrome.storage.sync.set({ autoClick: $togAutoclick.checked });
});
$togAutosubmit.addEventListener('change', () => {
  chrome.storage.sync.set({ autoSubmit: $togAutosubmit.checked });
});
$togScreenshot.addEventListener('change', async () => {
  const tab = await getActiveTab();
  const domain = domainOf(tab.url);
  const settings = await loadSettings();
  const map = settings.screenshotDomains || {};
  if ($togScreenshot.checked) map[domain] = true;
  else delete map[domain];
  chrome.storage.sync.set({ screenshotDomains: map });
});

/* ═══════════════════════════════════════════
   EXTRACT
   ═══════════════════════════════════════════ */
$extract.addEventListener('click', async () => {
  status('Extracting…');
  $answer.disabled = true;
  $resultCard.classList.add('hidden');
  currentPayload = null;

  try {
    const res = await sendToContent(activeTabId, { action: 'extract' });
    if (res.error) throw new Error(res.error);

    currentPayload = res.payload;
    $debugPayload.textContent = JSON.stringify(currentPayload, null, 2);

    const nChoices = currentPayload.choices.length;
    if (nChoices === 0) {
      status('Extracted question but found 0 choices. Try a different page or check Debug.', true);
    } else {
      status(`Extracted: "${currentPayload.question_text.substring(0, 80)}…" with ${nChoices} choices.`);
      $answer.disabled = false;
    }
  } catch (e) {
    status('Extraction failed: ' + e.message, true);
  }
});

/* ═══════════════════════════════════════════
   ANSWER WITH AI
   ═══════════════════════════════════════════ */
$answer.addEventListener('click', () => doAnswer());
$retry.addEventListener('click', () => doAnswer());

async function doAnswer() {
  if (!currentPayload) { status('Extract a question first.', true); return; }
  status('Querying AI…');
  $answer.disabled = true;

  try {
    // Optionally capture screenshot
    if ($togScreenshot.checked) {
      status('Capturing screenshot…');
      const ssRes = await sendToBackground({ action: 'captureScreenshot' });
      if (ssRes.success) currentPayload.screenshot = ssRes.screenshot;
    } else {
      currentPayload.screenshot = null;
    }

    const res = await sendToBackground({ action: 'queryAI', payload: currentPayload });
    if (res.error) throw new Error(res.error);

    currentResult = res.result;
    renderResult(currentResult);

    // Highlight on page
    const choice = currentPayload.choices.find(c => c.id === currentResult.selected_choice_id);
    if (choice) {
      await sendToContent(activeTabId, {
        action: 'highlight',
        selectorHint: choice.selector_hint,
        choiceText: choice.text
      });

      // Auto-click if enabled
      if ($togAutoclick.checked) {
        await sendToContent(activeTabId, {
          action: 'clickChoice',
          selectorHint: choice.selector_hint,
          choiceText: choice.text
        });
        status('Answer selected and clicked.');

        // Auto-submit if enabled (with small delay for confirmation)
        if ($togAutosubmit.checked) {
          status('Auto-submitting in 1s…');
          setTimeout(async () => {
            const subRes = await sendToContent(activeTabId, { action: 'clickSubmit' });
            status(subRes.success ? 'Submitted.' : 'Could not find submit button.');
          }, 1000);
          return;
        }
      } else {
        status('Answer highlighted on page.');
      }
    } else {
      status('AI answered but could not map to a DOM choice.', true);
    }
  } catch (e) {
    status('AI error: ' + e.message, true);
  } finally {
    $answer.disabled = false;
  }
}

/* ── render result card ── */

function renderResult(r) {
  $resultCard.classList.remove('hidden');

  document.getElementById('res-question').textContent  = currentPayload.question_text;
  document.getElementById('res-selected').textContent   = `[${r.selected_choice_id}] ${r.selected_choice_text}`;
  document.getElementById('res-confidence').textContent = `${(r.confidence_0_to_1 * 100).toFixed(0)}%`;
  document.getElementById('res-rationale').textContent  = r.rationale_short || '—';

  // Confidence bar
  document.getElementById('conf-fill').style.width = `${r.confidence_0_to_1 * 100}%`;
  const barColor = r.confidence_0_to_1 >= 0.7 ? '#4caf50'
                 : r.confidence_0_to_1 >= 0.4 ? '#ff9800'
                 : '#f44336';
  document.getElementById('conf-fill').style.background = barColor;

  // Choices list
  const $list = document.getElementById('res-choices');
  $list.innerHTML = '';
  for (const c of currentPayload.choices) {
    const li = document.createElement('li');
    li.textContent = `[${c.id}] ${c.text}`;
    if (c.id === r.selected_choice_id) li.style.fontWeight = '700';
    $list.appendChild(li);
  }

  // Follow-up
  const $fw = document.getElementById('res-followup-wrap');
  if (r.needs_more_context) {
    $fw.classList.remove('hidden');
    document.getElementById('res-followup').textContent = r.followup_request || 'Model requested more context.';
  } else {
    $fw.classList.add('hidden');
  }
}

/* ═══════════════════════════════════════════
   DEBUG
   ═══════════════════════════════════════════ */
$copyDebug.addEventListener('click', async () => {
  const logsRes = await sendToBackground({ action: 'getLogs' });
  const bundle = {
    payload: currentPayload,
    result: currentResult,
    logs: logsRes?.logs || [],
    ua: navigator.userAgent,
    ts: new Date().toISOString()
  };
  await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
  $copyDebug.textContent = 'Copied!';
  setTimeout(() => { $copyDebug.textContent = 'Copy Debug Bundle'; }, 1500);
});

// Refresh debug logs on expand
document.getElementById('debug-section').addEventListener('toggle', async (e) => {
  if (e.target.open) {
    const logsRes = await sendToBackground({ action: 'getLogs' });
    $debugLogs.textContent = JSON.stringify(logsRes?.logs?.slice(-20) || [], null, 2);
  }
});

/* ── Options button ── */
$options.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});
