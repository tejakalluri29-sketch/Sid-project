/* ──────────────────────────────────────────────
   popup.js – Popup controller (single + multi-question)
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
const $progress      = document.getElementById('progress-bar');
const $progressFill  = document.getElementById('progress-fill');
const $progressText  = document.getElementById('progress-text');
const $btnCancel     = document.getElementById('btn-cancel');

/* ── state ── */
let currentPayload = null;   // single-question payload
let currentResult  = null;   // single-question result
let activeTabId    = null;

// multi-question state
let allQuestions = [];
let allResults  = [];
let isMultiMode = false;
let isCancelled = false;

/* ── helpers ── */

function status(msg, isError) {
  $status.textContent = msg;
  $status.className   = 'status' + (isError ? ' error' : '');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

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

function updateProgress(current, total) {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  $progressFill.style.width = `${pct}%`;
  $progressText.textContent = `${current}/${total}`;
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
      await injectContentScript(activeTabId);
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
   EXTRACT  (uses extractAll – detects multi vs single)
   ═══════════════════════════════════════════ */
$extract.addEventListener('click', async () => {
  status('Extracting…');
  $answer.disabled = true;
  $resultCard.classList.add('hidden');
  $progress.classList.add('hidden');
  currentPayload = null;
  allQuestions = [];
  allResults  = [];
  isCancelled = false;

  try {
    const res = await sendToContent(activeTabId, { action: 'extractAll' });
    if (res.error) throw new Error(res.error);

    if (!res.totalCount || res.totalCount <= 1) {
      // ── single-question mode ──
      isMultiMode = false;
      currentPayload = res.questions[0];
      $answer.textContent = 'Answer with AI';
      $debugPayload.textContent = JSON.stringify(currentPayload, null, 2);

      const nChoices = currentPayload.choices.length;
      if (nChoices === 0) {
        status('Extracted question but found 0 choices. Try a different page or check Debug.', true);
      } else {
        status(`Extracted: "${currentPayload.question_text.substring(0, 80)}…" with ${nChoices} choices.`);
        $answer.disabled = false;
      }
    } else {
      // ── multi-question mode ──
      isMultiMode = true;
      allQuestions = res.questions;
      $answer.textContent = `Answer All (${res.totalCount})`;
      $debugPayload.textContent = JSON.stringify(allQuestions, null, 2);

      const totalChoices = allQuestions.reduce((s, q) => s + q.choices.length, 0);
      status(`Found ${res.totalCount} questions (${totalChoices} total choices). Click "Answer All" to begin.`);
      $answer.disabled = false;
    }
  } catch (e) {
    status('Extraction failed: ' + e.message, true);
  }
});

/* ═══════════════════════════════════════════
   ANSWER – routes to single or multi handler
   ═══════════════════════════════════════════ */
$answer.addEventListener('click', () => {
  if (isMultiMode) doAnswerAll();
  else doAnswer();
});
$retry.addEventListener('click', () => {
  if (isMultiMode) doAnswerAll();
  else doAnswer();
});

/* ── Cancel button ── */
$btnCancel.addEventListener('click', () => { isCancelled = true; });

/* ═══════════════════════════════════════════
   SINGLE-QUESTION ANSWER  (unchanged logic)
   ═══════════════════════════════════════════ */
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

        // Auto-submit if enabled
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

/* ═══════════════════════════════════════════
   MULTI-QUESTION ANSWER  (sequential loop)
   ═══════════════════════════════════════════ */
async function doAnswerAll() {
  if (!allQuestions.length) { status('Extract questions first.', true); return; }

  $answer.disabled  = true;
  $extract.disabled = true;
  $progress.classList.remove('hidden');
  $btnCancel.classList.remove('hidden');
  $resultCard.classList.add('hidden');
  isCancelled = false;
  allResults  = [];

  // Capture one screenshot to share across all questions
  let screenshot = null;
  if ($togScreenshot.checked) {
    status('Capturing screenshot…');
    try {
      const ssRes = await sendToBackground({ action: 'captureScreenshot' });
      if (ssRes.success) screenshot = ssRes.screenshot;
    } catch (_) { /* proceed without screenshot */ }
  }

  for (let i = 0; i < allQuestions.length; i++) {
    if (isCancelled) {
      status(`Cancelled after ${i} of ${allQuestions.length} questions.`, true);
      break;
    }

    const q = allQuestions[i];
    updateProgress(i, allQuestions.length);
    status(`Answering ${i + 1}/${allQuestions.length}: "${q.question_text.substring(0, 60)}…"`);

    try {
      q.screenshot = screenshot;

      // Query AI (batchMode shortens rate-limit interval)
      const res = await sendToBackground({ action: 'queryAI', payload: q, batchMode: true });
      if (res.error) throw new Error(res.error);

      allResults.push(res.result);

      // Find the matching choice
      const choice = q.choices.find(c => c.id === res.result.selected_choice_id);
      if (choice) {
        // Highlight briefly
        await sendToContent(activeTabId, {
          action: 'highlight',
          selectorHint: choice.selector_hint,
          choiceText: choice.text
        });

        // Always click in multi-mode (the point is to fill in all answers)
        await sendToContent(activeTabId, {
          action: 'clickChoice',
          selectorHint: choice.selector_hint,
          choiceText: choice.text
        });
      }
    } catch (e) {
      allResults.push({ error: e.message, questionIndex: i });
      // Continue to the next question
    }

    // Short pause between questions for visual feedback
    if (i < allQuestions.length - 1) {
      await sleep(400);
    }
  }

  // ── All done ──
  updateProgress(allQuestions.length, allQuestions.length);
  renderMultiResult();

  const answered = allResults.filter(r => !r.error).length;
  const errors   = allResults.filter(r => r.error).length;

  if (!isCancelled && $togAutosubmit.checked) {
    // Submit after all questions are answered
    status(`All ${answered} answered. Submitting in 2s…`);
    await sleep(2000);
    if (!isCancelled) {
      const subRes = await sendToContent(activeTabId, { action: 'clickSubmit' });
      status(subRes.success
        ? `Done: ${answered}/${allQuestions.length} answered and submitted.`
        : `Done: ${answered} answered. Could not find submit button.`);
    }
  } else if (!isCancelled) {
    status(
      `Done: ${answered}/${allQuestions.length} answered.` +
      (errors ? ` (${errors} errors)` : '') +
      ' Click submit when ready.'
    );
  }

  $answer.disabled  = false;
  $extract.disabled = false;
  $btnCancel.classList.add('hidden');
}

/* ── render result card (single question) ── */

function renderResult(r) {
  $resultCard.classList.remove('hidden');

  document.getElementById('res-question').textContent  = currentPayload.question_text;
  document.getElementById('res-selected').textContent   = `[${r.selected_choice_id}] ${r.selected_choice_text}`;
  document.getElementById('res-confidence').textContent = `${(r.confidence_0_to_1 * 100).toFixed(0)}%`;
  document.getElementById('res-rationale').textContent  = r.rationale_short || '—';

  document.getElementById('conf-fill').style.width = `${r.confidence_0_to_1 * 100}%`;
  const barColor = r.confidence_0_to_1 >= 0.7 ? '#4caf50'
                 : r.confidence_0_to_1 >= 0.4 ? '#ff9800'
                 : '#f44336';
  document.getElementById('conf-fill').style.background = barColor;

  const $list = document.getElementById('res-choices');
  $list.innerHTML = '';
  for (const c of currentPayload.choices) {
    const li = document.createElement('li');
    li.textContent = `[${c.id}] ${c.text}`;
    if (c.id === r.selected_choice_id) li.style.fontWeight = '700';
    $list.appendChild(li);
  }

  const $fw = document.getElementById('res-followup-wrap');
  if (r.needs_more_context) {
    $fw.classList.remove('hidden');
    document.getElementById('res-followup').textContent = r.followup_request || 'Model requested more context.';
  } else {
    $fw.classList.add('hidden');
  }
}

/* ── render result card (multi-question summary) ── */

function renderMultiResult() {
  $resultCard.classList.remove('hidden');
  document.getElementById('res-followup-wrap').classList.add('hidden');

  document.getElementById('res-question').textContent = `${allQuestions.length} questions processed`;

  const $list = document.getElementById('res-choices');
  $list.innerHTML = '';
  let totalConf = 0, confCount = 0;

  for (let i = 0; i < allQuestions.length; i++) {
    const q = allQuestions[i];
    const r = allResults[i];
    const li = document.createElement('li');

    if (r && !r.error) {
      const pct = (r.confidence_0_to_1 * 100).toFixed(0);
      li.textContent = `Q${i + 1}: ${q.question_text.substring(0, 50)}… → ${r.selected_choice_text} (${pct}%)`;
      totalConf += r.confidence_0_to_1;
      confCount++;
    } else {
      li.textContent = `Q${i + 1}: ${q.question_text.substring(0, 50)}… → ERROR`;
      li.style.color = '#d32f2f';
    }
    $list.appendChild(li);
  }

  const avgConf = confCount > 0 ? totalConf / confCount : 0;
  document.getElementById('res-selected').textContent   = `${confCount}/${allQuestions.length} answered`;
  document.getElementById('res-confidence').textContent = `${(avgConf * 100).toFixed(0)}% avg`;
  document.getElementById('conf-fill').style.width      = `${avgConf * 100}%`;
  document.getElementById('conf-fill').style.background = avgConf >= 0.7 ? '#4caf50' : avgConf >= 0.4 ? '#ff9800' : '#f44336';
  document.getElementById('res-rationale').textContent  = 'See per-question results above.';
}

/* ═══════════════════════════════════════════
   DEBUG
   ═══════════════════════════════════════════ */
$copyDebug.addEventListener('click', async () => {
  const logsRes = await sendToBackground({ action: 'getLogs' });
  const bundle = {
    payload: isMultiMode ? allQuestions : currentPayload,
    results: isMultiMode ? allResults  : currentResult,
    logs: logsRes?.logs || [],
    ua: navigator.userAgent,
    ts: new Date().toISOString()
  };
  await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
  $copyDebug.textContent = 'Copied!';
  setTimeout(() => { $copyDebug.textContent = 'Copy Debug Bundle'; }, 1500);
});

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
