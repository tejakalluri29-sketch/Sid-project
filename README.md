# QA Agent – AI Answer Assistant (Chrome Extension, MV3)

AI-powered on-page question answering for **practice quizzes, internal training, accessibility, and form assistance**.

> **Not intended for proctored exams.** The extension detects proctoring indicators and refuses to operate on protected pages.

---

## Setup

### 1. Load the extension (unpacked)

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode** (toggle in top-right)
3. Click **Load unpacked** → select the `Sid-project/` folder
4. The QA Agent icon appears in your toolbar

### 2. Configure API key & endpoint

1. Click the QA Agent icon → gear icon (⚙), or right-click the icon → **Options**
2. Enter your **API Key** (e.g. an OpenAI key starting with `sk-…`)
3. **Endpoint URL** – defaults to `https://api.openai.com/v1/chat/completions`
   - Works with any OpenAI-compatible API (Ollama, LM Studio, Azure, Together, etc.)
   - For Ollama: `http://localhost:11434/v1/chat/completions`
4. **Model** – defaults to `gpt-4o`. Use any model name your endpoint supports.
5. Click **Save Settings**

### 3. Enable screenshot capture (optional)

Screenshots are **off by default** for privacy. To enable for a specific domain:

- In the popup, check **"Include screenshot (this domain)"**, OR
- In Options → Screenshot Permissions, add the domain manually

---

## How It Works – Architecture

```
┌─────────────┐     messages      ┌──────────────────┐
│  Popup UI   │ ◄──────────────► │  Content Script   │
│ (popup.js)  │                   │ (content_script.js│
└──────┬──────┘                   │  - Safety         │
       │                          │  - Extractor      │
       │ messages                 │  - Interaction    │
       ▼                          └──────────────────┘
┌──────────────────┐
│ Background SW    │
│(service_worker.js│ ──► fetch() ──► OpenAI-compatible API
│ - OpenAIClient   │
│ - Screenshot     │
│ - Rate limiter   │
│ - Logger         │
└──────────────────┘
```

### Flow

1. **Extract** – Popup tells content script to scan the DOM using heuristic strategies:
   - Finds question text via class names, headings near form controls, `aria-label`, `?`-ending paragraphs
   - Finds choices via radio inputs + labels, checkboxes, `role="radio"`, buttons in lists, class-name heuristics
   - Builds a structured JSON payload with truncation limits

2. **Safety check** – Before extraction, the content script scans for proctoring keywords (`proctored`, `honorlock`, `lockdown browser`, etc.), webcam/mic APIs, fullscreen lockdown, and sensitive fields (passwords, SSN, credit cards). If any are detected and safety mode is on, the extension refuses.

3. **Query AI** – Popup sends the payload to the background service worker, which calls the configured OpenAI-compatible endpoint with a system prompt enforcing strict JSON output. On JSON parse failure, it retries once with an explicit instruction.

4. **Render & Act** – The AI's answer (choice ID, confidence, rationale) is displayed in the popup. The content script highlights the chosen answer with a green outline. Optionally auto-clicks and auto-submits.

### Key files

| File | Purpose |
|------|---------|
| `manifest.json` | MV3 manifest – permissions, scripts, popup |
| `content/content_script.js` | DOM extraction, safety checks, highlighting, clicking |
| `background/service_worker.js` | API orchestration, screenshot capture, logging |
| `lib/openai_client.js` | OpenAI-compatible fetch client with retry |
| `lib/storage.js` | `chrome.storage.sync` wrapper with local fallback |
| `popup/popup.{html,css,js}` | Popup UI – controls, result card, debug view |
| `options/options.{html,css,js}` | Settings page – API config, safety, per-domain settings |

---

## Test Plan

### Scenario 1 – Standard HTML quiz with radio buttons
- **Page**: Any page with `<input type="radio">` and `<label>` pairs
- **Expected**: Question and all choices extracted; AI returns a selection; answer highlighted

### Scenario 2 – Custom quiz UI (buttons as choices)
- **Page**: Quiz using `<button>` elements inside `<ul>/<li>` for choices
- **Expected**: Extractor falls through to button/list-item strategy; choices detected

### Scenario 3 – Accessible quiz (ARIA roles)
- **Page**: Quiz using `role="radiogroup"` + `role="radio"` + `aria-label`
- **Expected**: Extractor picks up ARIA-based question and choices

### Scenario 4 – Proctored exam page (safety block)
- **Page**: Page containing "This exam is proctored by HonorLock"
- **Expected**: Safety banner shown; Extract button disabled; no AI query made

### Scenario 5 – Page with sensitive fields
- **Page**: Form containing a password or credit card field
- **Expected**: Safety check warns about sensitive fields; operation blocked

### Scenario 6 – Auto-click and auto-submit
- **Page**: Standard quiz with a Submit button
- **Expected**: With toggles on, answer is clicked and form submitted after 1s delay

### Scenario 7 – Screenshot enabled
- **Setup**: Enable screenshot for the test domain in popup
- **Expected**: Screenshot base64 attached to payload; vision model receives image

### Scenario 8 – Non-English quiz
- **Page**: Quiz in Spanish/French with `<html lang="es">`
- **Expected**: `detected_language` is "es"; model receives the question in original language

### Scenario 9 – No choices found (graceful fallback)
- **Page**: Plain text article with no form controls
- **Expected**: Status shows "0 choices found"; Answer button stays disabled

### Scenario 10 – Invalid API key
- **Setup**: Enter an invalid API key in Options
- **Expected**: Clear error message in popup status ("API 401: …"); no crash

---

## Privacy

- **Default**: Only extracted text (question + choices + limited page snippet) is sent to the AI endpoint
- **Screenshots**: Off by default; must be explicitly enabled per-domain
- **No telemetry**: The extension makes zero network requests except to the user-configured AI endpoint
- **No credential scraping**: Sensitive fields (passwords, SSN, credit card) trigger a safety block
- **Storage**: API key stored in `chrome.storage.sync` (encrypted by Chrome profile)
