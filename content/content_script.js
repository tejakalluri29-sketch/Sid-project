/* ──────────────────────────────────────────────
   content_script.js – DOM extraction, safety checks, and on-page actions
   Injected into every page via manifest content_scripts.
   ────────────────────────────────────────────── */
(() => {
  'use strict';
  if (window.__qaAgentLoaded) return;
  window.__qaAgentLoaded = true;

  /* ═══════════════════════════════════════════
     SAFETY MODULE
     ═══════════════════════════════════════════ */
  const Safety = {
    PROCTOR_KEYWORDS: [
      'proctored', 'proctoring', 'proctor', 'honorlock', 'respondus',
      'lockdown browser', 'honor code', 'academic integrity',
      'exam monitoring', 'webcam required', 'screen recording',
      'anti-cheat', 'cheating detection', 'examity', 'proctoru',
      'exam security', 'browser lockdown'
    ],
    SENSITIVE_RE: [
      /password/i, /ssn/i, /social.?security/i, /credit.?card/i,
      /card.?number/i, /cvv/i, /expir(?:y|ation)/i, /billing.?address/i
    ],

    checkProctoring() {
      const text = (document.body?.innerText || '').toLowerCase();
      const html = (document.body?.innerHTML || '').toLowerCase();
      const warnings = [];

      for (const kw of this.PROCTOR_KEYWORDS) {
        if (text.includes(kw) || html.includes(kw)) {
          warnings.push(`Proctoring indicator: "${kw}"`);
        }
      }
      if (html.includes('getusermedia') || html.includes('navigator.mediadevices')) {
        warnings.push('Page may request webcam / microphone access');
      }
      if (html.includes('requestfullscreen') || html.includes('fullscreenchange')) {
        warnings.push('Page uses Fullscreen API (possible lockdown)');
      }
      document.querySelectorAll('meta').forEach(m => {
        const c = (m.content || '').toLowerCase();
        if (c.includes('proctor')) warnings.push('Proctoring meta-tag detected');
      });
      return { isProctored: warnings.length > 0, warnings };
    },

    checkSensitiveFields() {
      const warnings = [];
      document.querySelectorAll('input, textarea').forEach(el => {
        if (el.type === 'password') { warnings.push('Password field on page'); return; }
        const blob = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
        for (const re of this.SENSITIVE_RE) {
          if (re.test(blob)) { warnings.push(`Sensitive field: ${blob.trim().substring(0, 60)}`); break; }
        }
      });
      return { hasSensitive: warnings.length > 0, warnings };
    },

    fullCheck() {
      const p = this.checkProctoring();
      const s = this.checkSensitiveFields();
      return {
        safe: !p.isProctored && !s.hasSensitive,
        proctoring: p,
        sensitive: s,
        allWarnings: [...p.warnings, ...s.warnings]
      };
    }
  };

  /* ═══════════════════════════════════════════
     EXTRACTOR MODULE
     ═══════════════════════════════════════════ */
  const MAX_TEXT   = 500;
  const MAX_SNIP   = 2000;
  const MAX_DOM    = 1500;

  const Extractor = {
    /* ---------- question text ---------- */
    findQuestionText() {
      const candidates = [];

      // 1 – class/id heuristics
      const qSels = [
        '[class*="question" i]', '[class*="prompt" i]', '[class*="stem" i]',
        '[id*="question" i]',    '[id*="prompt" i]',
        '[data-testid*="question" i]', '[role="heading"]'
      ];
      for (const sel of qSels) {
        try {
          document.querySelectorAll(sel).forEach(el => {
            const t = el.innerText?.trim();
            if (t && t.length > 10 && t.length < 2000)
              candidates.push({ text: t, score: 10 });
          });
        } catch (_) { /* invalid selector – skip */ }
      }

      // 2 – headings near form controls
      const controls = document.querySelectorAll(
        'input[type="radio"], input[type="checkbox"], [role="radio"], [role="option"]'
      );
      if (controls.length) {
        const cTop = controls[0].getBoundingClientRect().top;
        document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,legend,label').forEach(h => {
          const t = h.innerText?.trim();
          if (!t || t.length < 10) return;
          const hBot = h.getBoundingClientRect().bottom;
          if (hBot <= cTop + 50) {
            candidates.push({ text: t, score: 8 - (cTop - hBot) / 500 });
          }
        });
      }

      // 3 – paragraphs that end with "?"
      document.querySelectorAll('p, span, legend, figcaption').forEach(p => {
        const t = p.innerText?.trim();
        if (t && t.length > 20 && t.endsWith('?'))
          candidates.push({ text: t, score: 7 });
      });

      // 4 – fieldset / radiogroup aria-label & legend
      document.querySelectorAll('fieldset, [role="group"], [role="radiogroup"]').forEach(fs => {
        const ariaLabel = fs.getAttribute('aria-label');
        const labelledBy = fs.getAttribute('aria-labelledby');
        if (ariaLabel) candidates.push({ text: ariaLabel, score: 9 });
        if (labelledBy) {
          const ref = document.getElementById(labelledBy);
          if (ref) candidates.push({ text: ref.innerText?.trim(), score: 9 });
        }
        const legend = fs.querySelector('legend');
        if (legend) candidates.push({ text: legend.innerText?.trim(), score: 9 });
      });

      candidates.sort((a, b) => b.score - a.score);
      if (!candidates.length) return null;
      let best = candidates[0].text;
      if (best.length > MAX_TEXT) best = best.substring(0, MAX_TEXT) + '…';
      return best;
    },

    /* ---------- answer choices ---------- */
    findChoices() {
      const seen  = new Set();
      const out   = [];
      let   idx   = 0;
      const add   = (text, el) => {
        text = text?.trim();
        if (!text || seen.has(text)) return;
        seen.add(text);
        out.push({ id: `choice_${idx++}`, text: text.substring(0, MAX_TEXT), selector_hint: hint(el) });
      };

      // 1 – radio inputs
      document.querySelectorAll('input[type="radio"]').forEach(r => add(labelOf(r), r));

      // 2 – checkboxes (if no radios found)
      if (!out.length) {
        document.querySelectorAll('input[type="checkbox"]').forEach(cb => add(labelOf(cb), cb));
      }

      // 3 – role="radio" / role="option"
      if (!out.length) {
        document.querySelectorAll('[role="radio"], [role="option"], [role="menuitemradio"]').forEach(el => {
          add(el.innerText, el);
        });
      }

      // 4 – buttons / list items with choice-like containers
      if (!out.length) {
        document.querySelectorAll(
          'li > button, ul > li, ol > li, [class*="choice" i] > button, [class*="option" i] > button, [class*="answer" i] > button'
        ).forEach(el => {
          const t = el.innerText?.trim();
          if (t && t.length > 0 && t.length < 500) add(t, el);
        });
      }

      // 5 – generic class heuristics
      if (!out.length) {
        const sels = [
          '[class*="choice" i]', '[class*="option" i]', '[class*="answer" i]',
          '[data-testid*="choice" i]', '[data-testid*="option" i]'
        ];
        for (const sel of sels) {
          try {
            document.querySelectorAll(sel).forEach(el => {
              if (el.querySelectorAll('[class*="choice" i],[class*="option" i]').length > 1) return;
              const t = el.innerText?.trim();
              if (t && t.length > 0 && t.length < 500) add(t, el);
            });
          } catch (_) {}
        }
      }

      return out;
    },

    /* ---------- payload assembly ---------- */
    extract() {
      return {
        url:               location.href,
        title:             document.title,
        question_text:     this.findQuestionText() || '(Could not detect question text)',
        choices:           this.findChoices(),
        page_text_snippet: (document.body?.innerText || '').substring(0, MAX_SNIP),
        dom_summary:       this._domSummary(),
        screenshot:        null,          // filled by background if enabled
        detected_language: document.documentElement.lang
                           || document.querySelector('meta[http-equiv="content-language"]')?.content
                           || 'en',
        timestamp:         new Date().toISOString()
      };
    },

    _domSummary() {
      const lines = [];
      lines.push(`Forms: ${document.forms.length}`);
      lines.push(`Inputs: ${document.querySelectorAll('input,select,textarea').length}`);
      lines.push(`Radios: ${document.querySelectorAll('input[type="radio"]').length}`);
      const btns = Array.from(document.querySelectorAll('button,input[type="submit"]'))
                        .map(b => (b.innerText || b.value || '').trim())
                        .filter(Boolean).slice(0, 10);
      lines.push(`Buttons: ${btns.join(', ')}`);
      return lines.join('\n').substring(0, MAX_DOM);
    }
  };

  /* ═══════════════════════════════════════════
     MULTI-QUESTION EXTRACTION
     ═══════════════════════════════════════════ */

  /** Find the lowest common ancestor of a set of elements. */
  function findCommonAncestor(elements) {
    if (!elements.length) return document.body;
    let ancestor = elements[0].parentElement;
    while (ancestor && ancestor !== document.body) {
      if (elements.every(el => ancestor.contains(el))) return ancestor;
      ancestor = ancestor.parentElement;
    }
    return document.body;
  }

  /** Detect question containers on the page (returns array of DOM nodes). */
  function findQuestionContainers() {
    let containers;

    // Strategy 1: <fieldset> with form controls
    containers = [...document.querySelectorAll('fieldset')]
      .filter(fs => fs.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"]'));
    if (containers.length > 1) return dedup(containers);

    // Strategy 2: role="radiogroup" / role="group"
    containers = [...document.querySelectorAll('[role="radiogroup"], [role="group"]')]
      .filter(g => g.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"]'));
    if (containers.length > 1) return dedup(containers);

    // Strategy 3: class-based question containers
    const classSels = [
      '[class*="question" i]', '[data-testid*="question" i]',
      '[class*="problem" i]',  '[class*="quiz-item" i]'
    ];
    for (const sel of classSels) {
      try {
        containers = [...document.querySelectorAll(sel)]
          .filter(el => el.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="option"], button'));
        if (containers.length > 1) return dedup(containers);
      } catch (_) {}
    }

    // Strategy 4: group radios by shared name attribute → common ancestor
    const nameGroups = {};
    document.querySelectorAll('input[type="radio"]').forEach(r => {
      if (!r.name) return;
      (nameGroups[r.name] = nameGroups[r.name] || []).push(r);
    });
    const groupNames = Object.keys(nameGroups);
    if (groupNames.length > 1) {
      containers = groupNames.map(n => findCommonAncestor(nameGroups[n]));
      return dedup(containers);
    }

    // Strategy 5: <li> items with form controls
    containers = [...document.querySelectorAll('ol > li, ul > li')]
      .filter(li => li.querySelector('input[type="radio"], input[type="checkbox"]'));
    if (containers.length > 1) return dedup(containers);

    return []; // single-question page or unrecognised layout
  }

  /** Remove containers that are ancestors of other containers in the list. */
  function dedup(containers) {
    return containers.filter((c, i) =>
      !containers.some((other, j) => i !== j && c.contains(other) && c !== other)
    );
  }

  /** Extract question text scoped to a container. */
  function findQuestionTextInScope(scope) {
    const candidates = [];

    // class/id heuristics inside scope
    const qSels = [
      '[class*="question" i]', '[class*="prompt" i]', '[class*="stem" i]',
      '[id*="question" i]', '[id*="prompt" i]', '[role="heading"]'
    ];
    for (const sel of qSels) {
      try {
        scope.querySelectorAll(sel).forEach(el => {
          const t = el.innerText?.trim();
          if (t && t.length > 10 && t.length < 2000)
            candidates.push({ text: t, score: 10 });
        });
      } catch (_) {}
    }

    // <legend> or aria-label on the scope itself
    if (scope.tagName === 'FIELDSET') {
      const lg = scope.querySelector('legend');
      if (lg) candidates.push({ text: lg.innerText?.trim(), score: 11 });
    }
    const ariaLabel = scope.getAttribute('aria-label');
    if (ariaLabel) candidates.push({ text: ariaLabel, score: 11 });
    const labelledBy = scope.getAttribute('aria-labelledby');
    if (labelledBy) {
      const ref = document.getElementById(labelledBy);
      if (ref) candidates.push({ text: ref.innerText?.trim(), score: 11 });
    }

    // headings inside scope
    scope.querySelectorAll('h1,h2,h3,h4,h5,h6,p,legend,label').forEach(h => {
      const t = h.innerText?.trim();
      if (t && t.length > 10) candidates.push({ text: t, score: 8 });
    });

    // paragraphs ending with "?"
    scope.querySelectorAll('p, span').forEach(p => {
      const t = p.innerText?.trim();
      if (t && t.length > 20 && t.endsWith('?'))
        candidates.push({ text: t, score: 9 });
    });

    candidates.sort((a, b) => b.score - a.score);
    if (!candidates.length) return null;
    let best = candidates[0].text;
    if (best && best.length > MAX_TEXT) best = best.substring(0, MAX_TEXT) + '…';
    return best;
  }

  /** Extract choices scoped to a container. */
  function findChoicesInScope(scope) {
    const seen = new Set();
    const out  = [];
    let   idx  = 0;
    const add  = (text, el) => {
      text = text?.trim();
      if (!text || seen.has(text)) return;
      seen.add(text);
      out.push({ id: `choice_${idx++}`, text: text.substring(0, MAX_TEXT), selector_hint: hint(el) });
    };

    // radios
    scope.querySelectorAll('input[type="radio"]').forEach(r => add(labelOf(r), r));
    // checkboxes
    if (!out.length)
      scope.querySelectorAll('input[type="checkbox"]').forEach(cb => add(labelOf(cb), cb));
    // ARIA roles
    if (!out.length)
      scope.querySelectorAll('[role="radio"], [role="option"], [role="menuitemradio"]').forEach(el => add(el.innerText, el));
    // buttons / list items
    if (!out.length) {
      scope.querySelectorAll('li > button, ul > li, ol > li, button').forEach(el => {
        const t = el.innerText?.trim();
        if (t && t.length > 0 && t.length < 500) add(t, el);
      });
    }
    // class heuristics
    if (!out.length) {
      for (const sel of ['[class*="choice" i]','[class*="option" i]','[class*="answer" i]']) {
        try {
          scope.querySelectorAll(sel).forEach(el => {
            if (el.querySelectorAll('[class*="choice" i],[class*="option" i]').length > 1) return;
            const t = el.innerText?.trim();
            if (t && t.length > 0 && t.length < 500) add(t, el);
          });
        } catch (_) {}
      }
    }
    return out;
  }

  /** Extract all questions on the page; returns { questions[], totalCount }. */
  function extractAll() {
    const containers = findQuestionContainers();

    // fallback to single-question extraction
    if (containers.length <= 1) {
      return { questions: [Extractor.extract()], totalCount: 1 };
    }

    const lang = document.documentElement.lang
                 || document.querySelector('meta[http-equiv="content-language"]')?.content
                 || 'en';
    const domSummary = Extractor._domSummary();
    const questions  = [];

    for (let i = 0; i < containers.length; i++) {
      const c = containers[i];
      const qText   = findQuestionTextInScope(c);
      const choices = findChoicesInScope(c);
      if (!qText && choices.length === 0) continue; // skip empties

      questions.push({
        index:             i,
        url:               location.href,
        title:             document.title,
        question_text:     qText || '(Could not detect question text)',
        choices,
        page_text_snippet: (c.innerText || '').substring(0, MAX_SNIP),
        dom_summary:       domSummary,
        screenshot:        null,
        detected_language: lang,
        timestamp:         new Date().toISOString()
      });
    }

    return { questions, totalCount: questions.length };
  }

  /* ── helpers shared by Extractor ── */

  function labelOf(input) {
    if (input.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (lbl) return lbl.innerText;
    }
    const p = input.closest('label');
    if (p) return p.innerText;
    return input.parentElement?.innerText || '';
  }

  function hint(el) {
    if (!el) return '';
    if (el.id) return '#' + el.id;
    const parts = [el.tagName.toLowerCase()];
    if (el.name) parts.push(`[name="${el.name}"]`);
    if (el.type) parts.push(`[type="${el.type}"]`);
    if (el.value) parts.push(`[value="${el.value.substring(0, 50)}"]`);
    if (typeof el.className === 'string') {
      el.className.split(/\s+/).filter(c => c.length < 30).slice(0, 2).forEach(c => parts.push('.' + c));
    }
    const parent = el.parentElement;
    if (parent) {
      const sibs = [...parent.children].filter(s => s.tagName === el.tagName);
      if (sibs.length > 1) parts.push(`:nth-of-type(${sibs.indexOf(el) + 1})`);
    }
    return parts.join('');
  }

  /* ═══════════════════════════════════════════
     INTERACTION MODULE
     ═══════════════════════════════════════════ */
  const Interaction = {
    _highlighted: [],

    clearHighlights() {
      for (const { el, origOutline, origBg } of this._highlighted) {
        el.style.outline         = origOutline;
        el.style.backgroundColor = origBg;
      }
      this._highlighted = [];
    },

    _findEl(selectorHint, choiceText) {
      if (selectorHint) {
        try { const el = document.querySelector(selectorHint); if (el) return el; } catch (_) {}
      }
      // fallback – text match
      const all = document.querySelectorAll(
        'input[type="radio"], input[type="checkbox"], [role="radio"], [role="option"], button, li'
      );
      for (const el of all) {
        const lbl = labelOf(el) || el.innerText || '';
        if (fuzzy(lbl, choiceText)) return el;
      }
      return null;
    },

    highlight(selectorHint, choiceText) {
      this.clearHighlights();
      const el = this._findEl(selectorHint, choiceText);
      if (!el) return false;

      const targets = [el];
      if (el.id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl) targets.push(lbl);
      }
      const pLabel = el.closest('label');
      if (pLabel && !targets.includes(pLabel)) targets.push(pLabel);

      for (const t of targets) {
        this._highlighted.push({
          el: t,
          origOutline: t.style.outline,
          origBg:      t.style.backgroundColor
        });
        t.style.outline         = '3px solid #4CAF50';
        t.style.backgroundColor = 'rgba(76, 175, 80, 0.15)';
      }
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return true;
    },

    clickChoice(selectorHint, choiceText) {
      const el = this._findEl(selectorHint, choiceText);
      if (!el) return false;
      if (el.tagName === 'INPUT') {
        el.checked = true;
        el.click();
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('input',  { bubbles: true }));
      } else {
        el.click();
      }
      return true;
    },

    findSubmitBtn() {
      // explicit selectors first
      for (const sel of [
        'button[type="submit"]', 'input[type="submit"]',
        'button[class*="submit" i]', 'button[class*="next" i]',
        'button[class*="check" i]',  'button[class*="continue" i]'
      ]) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return el;
      }
      // text heuristic
      const kws = ['submit','next','check','continue','done','finish','grade','verify'];
      for (const btn of document.querySelectorAll('button, input[type="button"], a.btn, [role="button"]')) {
        const txt = (btn.innerText || btn.value || '').toLowerCase().trim();
        if (kws.some(k => txt.includes(k))) return btn;
      }
      return null;
    },

    clickSubmit() {
      const btn = this.findSubmitBtn();
      if (!btn) return false;
      btn.click();
      return true;
    }
  };

  function fuzzy(a, b) {
    if (!a || !b) return false;
    a = a.replace(/\s+/g, ' ').trim().toLowerCase();
    b = b.replace(/\s+/g, ' ').trim().toLowerCase();
    return a === b || a.includes(b) || b.includes(a);
  }

  /* ═══════════════════════════════════════════
     MESSAGE HANDLER  (popup / background ↔ content)
     ═══════════════════════════════════════════ */
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    try {
      switch (msg.action) {
        case 'ping':
          sendResponse({ ok: true });
          break;
        case 'checkSafety':
          sendResponse(Safety.fullCheck());
          break;
        case 'extract':
          sendResponse({ success: true, payload: Extractor.extract() });
          break;
        case 'extractAll':
          sendResponse({ success: true, ...extractAll() });
          break;
        case 'highlight':
          sendResponse({ success: Interaction.highlight(msg.selectorHint, msg.choiceText) });
          break;
        case 'clickChoice':
          sendResponse({ success: Interaction.clickChoice(msg.selectorHint, msg.choiceText) });
          break;
        case 'clickSubmit':
          sendResponse({ success: Interaction.clickSubmit() });
          break;
        case 'clearHighlights':
          Interaction.clearHighlights();
          sendResponse({ success: true });
          break;
        default:
          sendResponse({ error: `Unknown action: ${msg.action}` });
      }
    } catch (e) {
      sendResponse({ error: e.message });
    }
    return false;   // synchronous
  });
})();
