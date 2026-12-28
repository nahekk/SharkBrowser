'use strict';
/*
 * "Ask Claude" sidebar backend. Runs in the main process so the API key never
 * reaches a renderer. The key is encrypted with the OS keychain (safeStorage).
 * Without a saved key the SDK falls back to ANTHROPIC_API_KEY or an
 * `ant auth login` profile.
 */
const Anthropic = require('@anthropic-ai/sdk');
const { safeStorage, webContents } = require('electron');
const settings = require('./settings');

const MAX_PAGE_CHARS = 180000;
const active = new Map(); // requestId -> stream

// Models that support server-side refusal fallbacks.
const FALLBACK_MODELS = new Set(['claude-opus-5-6', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-sonnet-5-5']);

function getApiKey() {
  const stored = settings.get('claude.apiKeyEnc');
  if (!stored) return null;
  try {
    if (stored.startsWith('plain:')) return Buffer.from(stored.slice(6), 'base64').toString('utf8');
    return safeStorage.decryptString(Buffer.from(stored, 'base64'));
  } catch {
    return null;
  }
}

function setApiKey(key) {
  const trimmed = String(key || '').trim();
  if (!trimmed) {
    settings.set('claude.apiKeyEnc', '', { internal: true });
    return { hasKey: false };
  }
  if (trimmed.length > 400 || /\s/.test(trimmed)) throw new Error('INVALID_KEY');
  const value = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(trimmed).toString('base64')
    : `plain:${Buffer.from(trimmed, 'utf8').toString('base64')}`;
  settings.set('claude.apiKeyEnc', value, { internal: true });
  return { hasKey: true, encrypted: !value.startsWith('plain:') };
}

function makeClient() {
  const apiKey = getApiKey();
  return apiKey ? new Anthropic({ apiKey }) : new Anthropic();
}

/** Reads title, URL, selection and visible text from a tab, isolated from page scripts. */
async function readPage(tabId) {
  const wc = webContents.fromId(Number(tabId));
  if (!wc || wc.isDestroyed()) return null;
  const url = wc.getURL();
  if (!/^https?:|^file:/i.test(url)) return { url, title: wc.getTitle(), text: '', selection: '', truncated: false };
  const code = `(() => {
    const pick = document.querySelector('article, main, [role="main"]');
    const body = document.body ? document.body.innerText : '';
    const text = pick && pick.innerText.length > 600 ? pick.innerText : body;
    return { title: document.title, url: location.href, selection: String(getSelection() || ''), text };
  })()`;
  try {
    const result = await wc.executeJavaScriptInIsolatedWorld(1999, [{ code }]);
    const text = String(result?.text || '').replace(/\n{3,}/g, '\n\n');
    return {
      url: result?.url || url,
      title: result?.title || wc.getTitle(),
      selection: String(result?.selection || '').slice(0, 20000),
      text: text.slice(0, MAX_PAGE_CHARS),
      truncated: text.length > MAX_PAGE_CHARS,
    };
  } catch {
    return { url, title: wc.getTitle(), text: '', selection: '', truncated: false };
  }
}

function systemPrompt(lang) {
  return [
    'You are Claude, built into the sidebar of Shark, a privacy-focused web browser.',
    'Help the user understand, summarize and work with the web page they are viewing, or answer general questions.',
    'When page content is provided, ground your answer in it and say so if the page does not contain the answer.',
    'Keep answers focused and well structured; use Markdown (short paragraphs, lists, code blocks) where it helps.',
    `Reply in the language the user writes in. The browser interface language is ${lang === 'pl' ? 'Polish' : 'English'}.`,
  ].join(' ');
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-40)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 100000) }));
}

async function ask(sender, { requestId, messages, tabId, includePage }) {
  const send = (channel, payload) => {
    if (!sender.isDestroyed()) sender.send(channel, { requestId, ...payload });
  };
  const history = sanitizeMessages(messages);
  if (!history.length || history[0].role !== 'user') {
    send('claude:error', { code: 'bad_request' });
    return;
  }

  const system = [{ type: 'text', text: systemPrompt(settings.get('language')) }];
  let page = null;
  if (includePage && tabId) {
    page = await readPage(tabId);
    if (page && (page.text || page.selection)) {
      const parts = [`<page url="${page.url}" title="${String(page.title).replace(/"/g, "'")}">`];
      if (page.selection) parts.push(`<selection>\n${page.selection}\n</selection>`);
      parts.push(page.text);
      if (page.truncated) parts.push('[The page text was cut off here because it is very long.]');
      parts.push('</page>');
      system.push({ type: 'text', text: parts.join('\n'), cache_control: { type: 'ephemeral' } });
    }
  }
  if (page) send('claude:page', { title: page.title, url: page.url, truncated: page.truncated, used: Boolean(page.text || page.selection) });

  let client;
  try {
    client = makeClient();
  } catch {
    send('claude:error', { code: 'no_key' });
    return;
  }

  const model = settings.get('claude.model');
  const params = {
    model,
    max_tokens: 64000,
    system,
    messages: history,
    thinking: { type: 'adaptive', display: 'summarized' }, // the panel shows what Claude is thinking about
    output_config: { effort: settings.get('claude.effort') },
  };

  let stream;
  try {
    stream = FALLBACK_MODELS.has(model)
      ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : client.messages.stream(params);
  } catch (err) {
    send('claude:error', { code: classify(err), message: err.message });
    return;
  }
  active.set(requestId, stream);
  stream.on('text', (delta) => send('claude:delta', { delta }));
  stream.on('thinking', (delta) => send('claude:thinking', { delta }));

  try {
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') {
      send('claude:error', { code: 'refusal' });
    } else {
      send('claude:done', { stopReason: final.stop_reason, model: final.model });
    }
  } catch (err) {
    if (err instanceof Anthropic.APIUserAbortError) send('claude:done', { stopReason: 'aborted' });
    else send('claude:error', { code: classify(err), message: err.error?.error?.message || err.message });
  } finally {
    active.delete(requestId);
  }
}

function classify(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return 'auth';
  if (err instanceof Anthropic.RateLimitError) return 'rate_limit';
  if (err instanceof Anthropic.BadRequestError) return 'bad_request';
  if (err instanceof Anthropic.APIConnectionError) return 'network';
  if (err instanceof Anthropic.InternalServerError) return 'overloaded';
  if (err instanceof Anthropic.APIError) return 'api';
  if (/api.?key|auth|credential/i.test(String(err?.message))) return 'no_key';
  return 'unknown';
}

function cancel(requestId) {
  const stream = active.get(requestId);
  if (stream) stream.abort();
}

module.exports = { ask, cancel, readPage, setApiKey, hasKey: () => Boolean(getApiKey()) };
