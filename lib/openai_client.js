/* ──────────────────────────────────────────────
   openai_client.js – OpenAI-compatible chat-completions client
   ────────────────────────────────────────────── */

export class OpenAIClient {
  constructor(apiKey, endpoint, model) {
    this.apiKey   = apiKey;
    this.endpoint = endpoint;
    this.model    = model;
  }

  /* ── prompt builders ── */

  _systemPrompt() {
    return `You are a question-answering assistant. You receive a question and answer choices extracted from a web page. Select the single best answer.

RULES
1. Choose ONLY from the provided choices (use the exact choice id).
2. Return ONLY valid JSON – no markdown fences, no extra text.
3. JSON schema:
{
  "selected_choice_id":   "<id string>",
  "selected_choice_text": "<text of chosen option>",
  "confidence_0_to_1":    <float 0-1>,
  "rationale_short":      "<1-2 sentence explanation>",
  "needs_more_context":   <boolean>,
  "followup_request":     "<optional string – what extra info would help>"
}
4. If genuinely uncertain, set confidence low and needs_more_context true.
5. Never hallucinate facts. Only use information present in the provided context.`;
  }

  _userPrompt(payload) {
    const lines = [`Question: ${payload.question_text}`, '', 'Choices:'];
    for (const c of payload.choices) {
      lines.push(`  [${c.id}] ${c.text}`);
    }
    if (payload.page_text_snippet) {
      lines.push('', `Page context (truncated): ${payload.page_text_snippet}`);
    }
    if (payload.dom_summary) {
      lines.push('', `DOM summary: ${payload.dom_summary}`);
    }
    lines.push('', `URL: ${payload.url}`, `Title: ${payload.title}`);
    if (payload._retryNote) {
      lines.push('', payload._retryNote);
    }
    lines.push('', 'Respond with ONLY the JSON object.');
    return lines.join('\n');
  }

  /* ── API call ── */

  async query(payload, maxTokens = 2000) {
    const userContent = this._userPrompt(payload);

    // Build messages – include image if screenshot present
    const messages = [{ role: 'system', content: this._systemPrompt() }];

    if (payload.screenshot) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: userContent },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${payload.screenshot}` } }
        ]
      });
    } else {
      messages.push({ role: 'user', content: userContent });
    }

    const body = {
      model:       this.model,
      messages,
      max_tokens:  maxTokens,
      temperature: 0.1
    };

    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${this.apiKey}`
      },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`API ${res.status}: ${errBody.substring(0, 400)}`);
    }

    const data    = await res.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('Empty response from model');

    return this._parse(content);
  }

  /* ── JSON parsing with loose extraction ── */

  _parse(raw) {
    let str = raw.trim();

    // Strip markdown fences
    const fenceMatch = str.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenceMatch) str = fenceMatch[1].trim();

    // Try to isolate a JSON object even if surrounded by prose
    const objMatch = str.match(/\{[\s\S]*\}/);
    if (objMatch) str = objMatch[0];

    try {
      const obj = JSON.parse(str);
      if (obj.selected_choice_id === undefined) throw new Error('Missing selected_choice_id');
      if (obj.confidence_0_to_1  === undefined) obj.confidence_0_to_1 = 0.5;
      if (obj.rationale_short    === undefined) obj.rationale_short = '';
      if (obj.needs_more_context === undefined) obj.needs_more_context = false;
      return obj;
    } catch (e) {
      throw new Error(`JSON parse failed: ${e.message}\nRaw: ${raw.substring(0, 300)}`);
    }
  }

  /* ── Retry once if JSON parsing fails ── */

  async queryWithRetry(payload, maxTokens = 2000) {
    try {
      return await this.query(payload, maxTokens);
    } catch (e) {
      if (e.message.startsWith('JSON parse failed')) {
        payload._retryNote = 'IMPORTANT: Your previous reply was not valid JSON. Return ONLY a raw JSON object – no markdown, no extra text.';
        return await this.query(payload, maxTokens);
      }
      throw e;
    }
  }
}
