/* ============================================================
   Reo Code — dashboard client (vanilla, zero deps)
   ============================================================ */
'use strict';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, html) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html !== undefined) n.innerHTML = html;
  return n;
};
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  info: null,
  sessionId: null,
  streaming: false,
  abort: null,
  provider: 'groq',
  model: null,
  apiKey: '',
  baseUrl: '',
  tokens: { prompt: 0, completion: 0 },
};

/* ───────────────────────── api ───────────────────────── */

async function api(path, opts = {}) {
  // a wedged backend must surface as an error, not a spinner that never stops
  const timeoutMs = opts.timeoutMs || 120000;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch('/api' + path, {
      headers: { 'Content-Type': 'application/json' },
      ...opts,
      signal: opts.signal || ctl.signal,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    if (e.name === 'AbortError') {
      throw Object.assign(new Error(`Server did not answer within ${Math.round(timeoutMs / 1000)}s.`), {
        hint: 'Check `reo doctor` in the terminal, or reload the page.',
      });
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) {
    showUnlock();
    throw Object.assign(new Error('unauthorized'), { needsToken: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || res.statusText);
    err.hint = data.hint;
    err.detail = data.detail;
    err.models = data.models;
    throw err;
  }
  return data;
}

/* ───────────────────────── activity rail ───────────────────────── */

function railPush(name, arg) {
  const body = $('railBody');
  const empty = body.querySelector('.rail-empty');
  if (empty) empty.remove();
  const n = el('div', 'rail-item');
  n.innerHTML = `<div class="ri-name">⚙ ${esc(name)}</div>${esc(arg || '')}`;
  body.prepend(n);
  while (body.children.length > 40) body.lastChild.remove();
}

/* ───────────────────────── boot ───────────────────────── */

let booted = false;

async function boot() {
  try {
    state.info = await api('/state');
  } catch (e) {
    if (e.needsToken) return; // unlock panel is showing
    toast('Cannot reach Reo server', 'err');
    return;
  }
  booted = true;
  applyState();
  if (!state.info.configured) openSetup();
  const hash = new URLSearchParams(location.search).get('session');
  if (hash) openSession(hash);
  else if (state.info.sessions?.length) {
    // stay on a fresh screen but keep history in the sidebar
  }
  // restore theme
  const t = localStorage.getItem('reo-theme');
  if (t) document.documentElement.dataset.theme = t;
}

function applyState() {
  const i = state.info;
  if (!i) return;
  $('modelLabel').textContent = i.model || 'no model';
  $('providerLabel').textContent = i.provider ? i.provider : 'run setup';
  $('connDot').classList.toggle('on', !!i.configured);
  $('approveLabel').textContent = i.approveMode;
  $('cwdLabel').textContent = prettyCwd(i.cwd);
  renderSessions(i.sessions || []);
  renderServers(i.servers || []);
}

function prettyCwd(cwd) {
  if (!cwd) return '';
  const parts = cwd.split('/').filter(Boolean);
  return '~/' + parts.slice(-2).join('/');
}

/* ───────────────────────── sidebar ───────────────────────── */

function renderSessions(list) {
  const box = $('sessionList');
  box.innerHTML = '';
  if (!list.length) {
    box.appendChild(el('div', 'empty-hint', 'No sessions yet'));
    return;
  }
  for (const s of list) {
    const item = el('button', 'session-item' + (s.id === state.sessionId ? ' active' : ''));
    item.innerHTML = `<span class="s-ico">❯</span><span class="s-title">${esc(s.title || 'Untitled')}</span><span class="del" title="Delete">×</span>`;
    item.onclick = (e) => {
      if (e.target.classList.contains('del')) {
        e.stopPropagation();
        api('/sessions/' + s.id, { method: 'DELETE' }).then(() => refreshSessions());
        return;
      }
      openSession(s.id);
    };
    box.appendChild(item);
  }
}

async function refreshSessions() {
  try {
    const d = await api('/sessions');
    state.info.sessions = d.sessions;
    renderSessions(d.sessions);
  } catch {
    /* ignore */
  }
}

function renderServers(list) {
  const box = $('serverList');
  box.innerHTML = '';
  if (!list.length) {
    box.appendChild(el('div', 'empty-hint', 'Nothing running yet'));
    return;
  }
  for (const p of list) {
    const card = el('div', 'server-card');
    const alive = p.status === 'running';
    card.innerHTML = `
      <div class="server-top">
        <span class="live-dot ${alive ? '' : 'dead'}"></span>
        <span class="server-name">${esc((p.name || '').slice(0, 26))}</span>
        <span class="server-port">${p.port ? ':' + p.port : ''}</span>
      </div>
      ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" style="color:var(--success);font-size:11px;font-family:var(--mono);word-break:break-all">${esc(p.url.replace('https://', ''))}</a>` : ''}
      <div class="server-actions">
        ${p.port ? `<button data-act="link">${p.url ? 'New link' : 'Share'}</button>` : ''}
        <button data-act="logs">Logs</button>
        <button data-act="stop">Stop</button>
      </div>`;
    card.querySelector('[data-act="link"]')?.addEventListener('click', () => share(p.port));
    card.querySelector('[data-act="logs"]')?.addEventListener('click', () => showLogs(p));
    card.querySelector('[data-act="stop"]')?.addEventListener('click', async () => {
      await api('/processes/' + p.id, { method: 'DELETE' });
      refreshServers();
    });
    box.appendChild(card);
  }
}

async function refreshServers() {
  try {
    const d = await api('/state');
    state.info.servers = d.servers;
    state.info.sessions = d.sessions;
    renderServers(d.servers);
    renderSessions(d.sessions);
  } catch {
    /* ignore */
  }
}

/* ───────────────────────── chat ───────────────────────── */

function hideWelcome() {
  const w = $('welcome');
  if (w) w.style.display = 'none';
}

function showWelcome() {
  const w = $('welcome');
  if (w) w.style.display = '';
  $('messages').innerHTML = '';
}

function scrollToBottom(force) {
  const c = $('chat');
  const near = c.scrollHeight - c.scrollTop - c.clientHeight < 160;
  if (near || force) c.scrollTop = c.scrollHeight;
}

async function openSession(id) {
  try {
    const d = await api('/sessions/' + id);
    state.sessionId = id;
    $('sessionTitle').textContent = d.session.title || 'Session';
    hideWelcome();
    const box = $('messages');
    box.innerHTML = '';
    forEachTurn(d.session.messages, addUser, renderHistoryTurn);
    refreshSessions();
    closeMobile();
    setTimeout(() => scrollToBottom(true), 60);
  } catch (e) {
    toast('Could not load session', 'err');
  }
}

function newSession() {
  state.sessionId = null;
  $('sessionTitle').textContent = 'New session';
  showWelcome();
  refreshSessions();
  closeMobile();
}

function forEachTurn(messages, onUser, onAssistant) {
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.role === 'user') {
      onUser(m.content);
      i++;
      continue;
    }
    if (m.role === 'assistant') {
      const group = { text: '', tools: [] };
      while (i < messages.length && messages[i].role === 'assistant') {
        const a = messages[i];
        if (a.content) group.text += (group.text ? '\n\n' : '') + a.content;
        for (const tc of a.tool_calls || []) group.tools.push({ call: tc, result: null });
        i++;
        // attach any tool results that follow
        while (i < messages.length && messages[i].role === 'tool') {
          const t = messages[i];
          const slot = group.tools.find((x) => x.call.id === t.tool_call_id);
          if (slot) {
            try { slot.result = JSON.parse(t.content); } catch { slot.result = { ok: true, raw: t.content }; }
          }
          i++;
        }
      }
      onAssistant(group);
      continue;
    }
    i++;
  }
}

function renderHistoryTurn(group) {
  hideWelcome();
  const holder = el('div', 'msg assistant');
  holder.innerHTML = `<div class="who"><span class="mark">✻</span><span>Reo</span></div><div class="body"></div><div class="tools"></div>`;
  const body = holder.querySelector('.body');
  const toolsBox = holder.querySelector('.tools');
  if (group.text) body.innerHTML = renderMarkdown(group.text);
  for (const t of group.tools) {
    const ok = t.result && t.result.ok !== false;
    const node = el('div', 'tool');
    node.innerHTML = `
      <div class="tool-head">
        <span class="tool-ico">⚙</span>
        <span class="tool-name">${esc(t.call.function.name)}</span>
        <span class="tool-arg">${esc(summarizeArgs(t.call.function.name, safeJson(t.call.function.arguments)))}</span>
        <span class="tool-status">${ok ? '<span class="tool-ok">✓</span>' : '<span class="tool-fail">✗</span>'}</span>
      </div>
      <div class="tool-body"><pre>${esc(formatResult(t.call.function.name, t.result))}</pre></div>`;
    node.querySelector('.tool-head').onclick = () => node.classList.toggle('open');
    toolsBox.appendChild(node);
    if (t.call.function.name === 'share_port' && t.result && t.result.url) {
      toolsBox.appendChild(linkCard(t.result.url, 'public link · port ' + t.result.port));
    }
  }
  $('messages').appendChild(holder);
}

function safeJson(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

function addUser(text) {
  hideWelcome();
  const m = el('div', 'msg user');
  m.innerHTML = `<div class="bubble">${esc(text)}</div>`;
  $('messages').appendChild(m);
  scrollToBottom(true);
  return m;
}

function addAssistant(text) {
  const m = el('div', 'msg assistant');
  m.innerHTML = `<div class="who"><span class="mark">✻</span><span>Reo</span></div><div class="body"></div>`;
  const body = m.querySelector('.body');
  body.innerHTML = renderMarkdown(text);
  $('messages').appendChild(m);
  return { root: m, body };
}

/* ───────────────────────── markdown (tiny) ───────────────────────── */

function renderMarkdown(md) {
  const lines = String(md).split('\n');
  let html = '';
  let inCode = false;
  let codeLang = '';
  let buf = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      html += `</${listType}>`;
      listType = null;
    }
  };

  const inline = (t) => {
    let s = esc(t);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    // bare urls
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
    return s;
  };

  for (const raw of lines) {
    const fence = raw.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      if (!inCode) {
        inCode = true;
        codeLang = fence[1] || '';
        buf = [];
      } else {
        inCode = false;
        html += `<pre><button class="copy-code">copy</button><code class="lang-${esc(codeLang)}">${esc(buf.join('\n'))}</code></pre>`;
        codeLang = '';
        buf = [];
      }
      continue;
    }
    if (inCode) {
      buf.push(raw);
      continue;
    }
    const h = raw.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      closeList();
      const lvl = Math.min(3, h[1].length);
      html += `<h${lvl}>${inline(h[2])}</h${lvl}>`;
      continue;
    }
    const ul = raw.match(/^\s*[-*+]\s+(.*)$/);
    if (ul) {
      if (listType !== 'ul') {
        closeList();
        html += '<ul>';
        listType = 'ul';
      }
      html += `<li>${inline(ul[1])}</li>`;
      continue;
    }
    const ol = raw.match(/^\s*(\d+)\.\s+(.*)$/);
    if (ol) {
      if (listType !== 'ol') {
        closeList();
        html += '<ol>';
        listType = 'ol';
      }
      html += `<li>${inline(ol[2])}</li>`;
      continue;
    }
    if (/^\s*>\s?/.test(raw)) {
      closeList();
      html += `<blockquote>${inline(raw.replace(/^\s*>\s?/, ''))}</blockquote>`;
      continue;
    }
    if (/^\s*([-*_]\s*){3,}$/.test(raw)) {
      closeList();
      html += '<hr>';
      continue;
    }
    if (!raw.trim()) {
      closeList();
      continue;
    }
    closeList();
    html += `<p>${inline(raw)}</p>`;
  }
  if (inCode && buf.length) {
    html += `<pre><code>${esc(buf.join('\n'))}</code></pre>`;
  }
  closeList();
  return html;
}

/* ───────────────────────── streaming send ───────────────────────── */


async function send(text) {
  if (!text.trim() || state.streaming) return;
  if (!state.info.configured) {
    openSetup();
    return;
  }

  state.streaming = true;
  $('sendBtn').disabled = true;
  $('stopBtn').hidden = false;
  addUser(text);
  $('input').value = '';
  autosize();

  const ac = new AbortController();
  state.abort = ac;

  // one message bubble: text stream lives in .body, tool cards get their own row
  const holder = el('div', 'msg assistant');
  holder.innerHTML = `<div class="who"><span class="mark">✻</span><span>Reo</span></div>
    <div class="body"><span class="thinking"><span class="dots"><span></span><span></span><span></span></span>working</span></div>
    <div class="tools"></div>`;
  $('messages').appendChild(holder);
  const body = holder.querySelector('.body');
  const toolsBox = holder.querySelector('.tools');
  let buffer = '';
  let started = false;
  const toolEls = {};

  const ctx = {
    body,
    holder,
    toolsBox,
    toolEls,
    textMode: true,
    handle(ev) {
      switch (ev.type) {
        case 'delta': {
          if (!started) {
            started = true;
            body.innerHTML = '';
            body.classList.add('cursor-blink');
          }
          if (!ctx.textMode) {
            // model resumed talking after tools — start a fresh text block
            ctx.textMode = true;
            body.innerHTML = '';
            buffer = ev.text;
          } else {
            buffer += ev.text;
          }
          body.innerHTML = renderMarkdown(buffer) + '<span class="cursor-blink"></span>';
          break;
        }
        case 'reasoning': {
          if (!started) body.innerHTML = '<span class="thinking"><span class="dots"><span></span><span></span><span></span></span>thinking</span>';
          break;
        }
        case 'tool_start': {
          ctx.textMode = false;
          const node = el('div', 'tool');
          node.dataset.id = ev.id;
          node.innerHTML = `
            <div class="tool-head">
              <span class="tool-ico">⚙</span>
              <span class="tool-name">${esc(ev.name)}</span>
              <span class="tool-arg">${esc(summarizeArgs(ev.name, ev.args))}</span>
              <span class="tool-status"><span class="tool-spin"></span></span>
            </div>
            <div class="tool-body"><pre>${esc(JSON.stringify(ev.args, null, 2))}</pre></div>`;
          node.querySelector('.tool-head').onclick = () => node.classList.toggle('open');
          toolsBox.appendChild(node);
          toolEls[ev.id] = node;
          railPush(ev.name, summarizeArgs(ev.name, ev.args));
          break;
        }
        case 'tool_end': {
          const node = toolEls[ev.id];
          if (!node) break;
          const ok = ev.result && ev.result.ok !== false;
          node.querySelector('.tool-status').innerHTML = ok ? '<span class="tool-ok">✓</span>' : '<span class="tool-fail">✗</span>';
          const pre = node.querySelector('.tool-body pre');
          pre.textContent = formatResult(ev.name, ev.result);
          if (ev.name === 'share_port' && ev.result && ev.result.ok && ev.result.url) {
            toolsBox.appendChild(linkCard(ev.result.url, 'public link · port ' + ev.result.port));
          }
          if (!ok) node.classList.add('open');
          break;
        }
        case 'tunnel': {
          toolsBox.appendChild(linkCard(ev.url, 'tunnel · port ' + ev.port));
          toast('Public link ready', 'ok');
          break;
        }
        case 'approval': {
          toolsBox.appendChild(approveCard(ev));
          break;
        }
        case 'question': {
          toolsBox.appendChild(questionCard(ev));
          break;
        }
        case 'done': {
          const line = el('div', 'done-line');
          line.innerHTML = `<span>✻ done</span><span class="sep">·</span><span>${ev.steps} step${ev.steps === 1 ? '' : 's'}</span><span class="sep">·</span><span>${ev.toolsUsed} tool call${ev.toolsUsed === 1 ? '' : 's'}</span>`;
          toolsBox.appendChild(line);
          break;
        }
        case 'error': {
          started = true;
          body.innerHTML = `<div class="err-box">${esc(ev.message)}${ev.hint ? `<div class="hint">${esc(ev.hint)}</div>` : ''}</div>`;
          break;
        }
        case 'session': {
          state.sessionId = ev.id;
          $('sessionTitle').textContent = ev.title || 'Session';
          break;
        }
      }
    },
  };

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, sessionId: state.sessionId }),
      signal: ac.signal,
    });

    if (!res.ok || !res.body) {
      const err = await res.json().catch(() => ({}));
      throw Object.assign(new Error(err.error || 'request failed'), { hint: err.hint });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = sseBuf.indexOf('\n\n')) !== -1) {
        const chunk = sseBuf.slice(0, idx);
        sseBuf = sseBuf.slice(idx + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line.slice(6));
        } catch {
          continue;
        }
        ctx.handle(ev);
        scrollToBottom();
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      body.innerHTML += `<p style="color:var(--text-faint)">■ stopped</p>`;
    } else {
      body.innerHTML = `<div class="err-box">${esc(e.message)}${e.hint ? `<div class="hint">${esc(e.hint)}</div>` : ''}</div>`;
    }
  } finally {
    state.streaming = false;
    state.abort = null;
    $('sendBtn').disabled = false;
    $('stopBtn').hidden = true;
    body.classList.remove('cursor-blink');
    if (buffer && started) {
      body.innerHTML = renderMarkdown(buffer);
      decorateCode(body);
    } else if (!started && !body.querySelector('.err-box')) {
      body.innerHTML = '<p style="color:var(--text-faint)">(no output)</p>';
    }
    refreshServers();
    refreshSessions();
    scrollToBottom();
  }
}

function summarizeArgs(name, a = {}) {
  switch (name) {
    case 'read_file':
    case 'write_file':
    case 'edit_file':
      return a.path || '';
    case 'shell':
      return (a.command || '').slice(0, 80);
    case 'search':
      return (a.pattern || '') + (a.glob ? ' in ' + a.glob : '');
    case 'start_server':
      return (a.command || '').slice(0, 60);
    case 'share_port':
      return ':' + (a.port || '');
    case 'http_request':
      return (a.method || 'GET') + ' ' + (a.url || '');
    case 'list_files':
      return a.path || '.';
    default:
      return JSON.stringify(a).slice(0, 80);
  }
}

function formatResult(name, r) {
  if (!r) return 'no result';
  if (r.ok === false) return '✗ ' + (r.error || 'failed');
  if (name === 'shell') {
    return `$ ${''}\n${r.stdout || ''}${r.stderr ? '\n[stderr]\n' + r.stderr : ''}\n[exit ${r.exitCode}]`;
  }
  if (name === 'read_file') return r.content || '';
  if (name === 'start_server') return `id ${r.id} · ${r.status}${r.port ? ' · :' + r.port : ''}\n\n${r.logs || ''}`;
  if (name === 'share_port') return r.url || JSON.stringify(r);
  if (name === 'todo_write') return (r.todos || []).map((t) => `${t.status === 'done' ? '✓' : t.status === 'in_progress' ? '◐' : '○'} ${t.task}`).join('\n');
  return JSON.stringify(r, null, 2).slice(0, 5000);
}

function linkCard(url, label) {
  const n = el('div', 'link-card');
  n.innerHTML = `
    <span class="lc-ico">🔗</span>
    <div style="min-width:0">
      <div class="lc-label">${esc(label || 'public link')}</div>
      <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>
    </div>
    <div class="lc-actions">
      <button data-act="copy">Copy</button>
      <button data-act="open">Open</button>
    </div>`;
  n.querySelector('[data-act="copy"]').onclick = () => {
    navigator.clipboard?.writeText(url);
    toast('Link copied', 'ok');
  };
  n.querySelector('[data-act="open"]').onclick = () => window.open(url, '_blank');
  return n;
}

function approveCard(ev) {
  const n = el('div', 'approve');
  n.innerHTML = `
    <div class="ap-title">⚠ Approval needed · ${esc(ev.title || 'command')}</div>
    <code>${esc(ev.detail || '')}</code>
    <div class="ap-actions">
      <button class="primary" data-act="yes">Run it</button>
      <button data-act="no">Skip</button>
      <button data-act="always">Always allow</button>
    </div>`;
  const finish = (allow, always) => {
    api('/approve', { method: 'POST', body: { id: ev.id, allow } }).catch(() => {});
    if (always) api('/config', { method: 'POST', body: { approveMode: 'auto' } }).then(applyState).catch(() => {});
    n.querySelector('.ap-actions').innerHTML = `<span style="color:var(--text-faint);font-size:12px">${allow ? '✓ approved' : '✗ skipped'}</span>`;
  };
  n.querySelector('[data-act="yes"]').onclick = () => finish(true);
  n.querySelector('[data-act="no"]').onclick = () => finish(false);
  n.querySelector('[data-act="always"]').onclick = () => finish(true, true);
  return n;
}

function questionCard(ev) {
  const n = el('div', 'approve');
  const opts = (ev.options || []).map((o, i) => `<button data-i="${i}">${esc(o)}</button>`).join('');
  n.innerHTML = `
    <div class="ap-title">◆ ${esc(ev.question)}</div>
    <div class="ap-actions">${opts || '<input class="field" id="qInput" placeholder="type answer">'}</div>`;
  const sendAns = (answer) => {
    api('/answer', { method: 'POST', body: { id: ev.id, answer } }).catch(() => {});
    n.querySelector('.ap-actions').innerHTML = `<span style="color:var(--text-faint);font-size:12px">→ ${esc(answer)}</span>`;
  };
  (ev.options || []).forEach((o, i) => {
    n.querySelector(`[data-i="${i}"]`).onclick = () => sendAns(o);
  });
  if (!(ev.options || []).length) {
    n.querySelectorAll('button').forEach(() => {});
  }
  return n;
}

/* copy buttons inside rendered markdown */
function decorateCode(root) {
  root.querySelectorAll('pre .copy-code').forEach((btn) => {
    btn.onclick = () => {
      const code = btn.parentElement.querySelector('code');
      navigator.clipboard?.writeText(code.textContent);
      btn.textContent = 'copied';
      setTimeout(() => (btn.textContent = 'copy'), 1200);
    };
  });
}

/* ───────────────────────── composer ───────────────────────── */

function autosize() {
  const t = $('input');
  t.style.height = 'auto';
  t.style.height = Math.min(200, t.scrollHeight) + 'px';
}

function setupComposer() {
  const input = $('input');
  input.addEventListener('input', autosize);
  input.addEventListener('focus', () => $('composer').classList.add('focus'));
  input.addEventListener('blur', () => $('composer').classList.remove('focus'));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(input.value);
    }
  });
  $('sendBtn').onclick = () => send(input.value);
  $('stopBtn').onclick = () => state.abort?.abort();
  document.querySelectorAll('#suggestions button').forEach((b) => {
    b.onclick = () => {
      send(b.dataset.prompt);
    };
  });
  $('input').focus();
}

/* ───────────────────────── unlock (token) ───────────────────────── */

function showUnlock() {
  $('chatInner').innerHTML = `
    <div class="welcome" style="padding-top:12vh">
      <div class="welcome-art">✻</div>
      <h1>Dashboard locked<span class="accent">.</span></h1>
      <p class="welcome-sub">Har Reo dashboard ek personal token se protected hota hai.
        Wo token terminal pe <code style="font-family:var(--mono)">reo web</code> chalane par dikhta hai —
        ya link ke end mein <code style="font-family:var(--mono)">?token=…</code> hota hai.</p>
      <div class="unlock-box">
        <input id="unlockInput" class="field" placeholder="paste access token" spellcheck="false" autocomplete="off" />
        <button class="primary-btn" id="unlockBtn">Unlock</button>
      </div>
      <div class="unlock-err" id="unlockErr" hidden></div>
    </div>`;
  $('composer').style.display = 'none';
  $('unlockBtn').onclick = async () => {
    const token = $('unlockInput').value.trim();
    if (!token) return;
    try {
      const r = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!r.ok) throw new Error('Invalid token');
      location.reload();
    } catch (e) {
      $('unlockErr').textContent = 'Token galat lag raha hai — dobara try karo.';
      $('unlockErr').hidden = false;
    }
  };
  $('unlockInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('unlockBtn').click();
  });
  setTimeout(() => $('unlockInput')?.focus(), 100);
}

/* ───────────────────────── setup modal ───────────────────────── */

function providerIcon(id) {
  return { groq: '⚡', gemini: '✦', openrouter: '🛰', openai: '◍', custom: '⚙' }[id] || '◍';
}

function openSetup() {
  const providers = state.info?.providers || [];
  state.provider = state.info?.provider || 'groq';
  state.model = state.info?.model || null;
  state.apiKey = '';
  $('setupError').hidden = true;
  const grid = $('providerGrid');
  grid.innerHTML = '';
  providers.forEach((p) => {
    const card = el('button', 'provider-card' + (p.id === state.provider ? ' sel' : ''));
    card.innerHTML = `
      <div class="pc-name">${providerIcon(p.id)} ${esc(p.label)} ${p.id === 'gemini' ? '<span class="pc-badge">1500/day free</span>' : p.id === 'groq' ? '<span class="pc-badge">free tier</span>' : ''}</div>
      <div class="pc-tag">${esc(p.tagline)}</div>`;
    card.onclick = () => {
      state.provider = p.id;
      state.model = null;
      grid.querySelectorAll('.provider-card').forEach((c) => c.classList.remove('sel'));
      card.classList.add('sel');
      syncProviderFields();
    };
    grid.appendChild(card);
  });
  $('apiKeyInput').value = '';
  $('modelInput').value = '';
  syncProviderFields();
  showModal('setupModal');
  setTimeout(() => $('apiKeyInput').focus(), 120);
}

function currentProvider() {
  return (state.info?.providers || []).find((p) => p.id === state.provider) || {};
}

function syncProviderFields() {
  const p = currentProvider();
  $('keyHint').innerHTML = `${esc(p.keyHint || '')}${p.docs ? ` · <a href="${esc(p.docs)}" target="_blank" rel="noopener">get key ↗</a>` : ''}`;
  $('baseUrlRow').hidden = state.provider !== 'custom';
  $('keyBlock').querySelector('.step-label').innerHTML =
    `<span class="step-num">2</span> API key${state.info?.apiKeyMasked && state.info.provider === state.provider ? ` <span style="color:var(--text-faint);font-weight:400;font-size:11.5px">(saved ${esc(state.info.apiKeyMasked)})</span>` : ''}`;

  const list = $('modelList');
  list.innerHTML = '';
  const models = p.models || [];
  const pick = state.model || (models.find((m) => m.recommended) || models[0] || {}).id;
  state.model = pick;
  models.forEach((m) => {
    const row = el('button', 'model-row' + (m.id === state.model ? ' sel' : ''));
    row.innerHTML = `
      <span class="mr-radio"></span>
      <span>${esc(m.label)}</span>
      ${m.recommended ? '<span class="mr-rec">recommended</span>' : ''}
      ${m.id !== m.label ? `<span class="mr-id">${esc(m.id)}</span>` : ''}`;
    row.onclick = () => {
      state.model = m.id;
      list.querySelectorAll('.model-row').forEach((r) => r.classList.remove('sel'));
      row.classList.add('sel');
      $('modelInput').value = '';
    };
    list.appendChild(row);
  });
  if (state.provider === 'custom') {
    const row = el('div', 'field-hint', 'No built-in list — type the model id below (e.g. llama3.1, gpt-4o).');
    list.appendChild(row);
  }
}

async function saveSetup() {
  const btn = $('setupSave');
  const err = $('setupError');
  err.hidden = true;
  const p = currentProvider();
  const apiKey = $('apiKeyInput').value.trim() || (state.info.provider === state.provider ? '__saved__' : '');
  const model = $('modelInput').value.trim() || state.model;
  const baseUrl = state.provider === 'custom' ? $('baseUrlInput').value.trim() : p.baseUrl;

  if (state.provider !== 'custom' && !apiKey && !state.info.apiKeyMasked) {
    err.textContent = 'Paste your API key to continue.';
    err.hidden = false;
    return;
  }
  if (!model) {
    err.textContent = 'Choose or type a model id.';
    err.hidden = false;
    return;
  }

  btn.disabled = true;
  btn.querySelector('.btn-label').textContent = 'Verifying…';
  btn.querySelector('.btn-spinner').hidden = false;

  try {
    const body = { provider: state.provider, model, baseUrl };
    if (apiKey && apiKey !== '__saved__') body.apiKey = apiKey;
    else if (state.info.apiKeyMasked) body.apiKey = ''; // server reuses saved key
    const r = await api('/setup', { method: 'POST', body });
    state.info = await api('/state');
    applyState();
    hideModal('setupModal');
    if (r.healed) {
      toast(`"${r.healed.from}" retired → using ${r.healed.to}`, 'ok');
    } else {
      toast(`Connected · ${r.verify.ms}ms`, 'ok');
    }
  } catch (e) {
    err.innerHTML =
      `<strong>${esc(e.message)}</strong>` +
      (e.detail ? `<div style="color:var(--text-dim);margin-top:6px">provider said: ${esc(e.detail)}</div>` : '') +
      (e.hint ? `<div style="color:var(--text-dim);margin-top:6px;white-space:pre-line">${esc(e.hint)}</div>` : '') +
      (Array.isArray(e.models) && e.models.length
        ? `<div style="margin-top:8px;font-family:var(--mono);font-size:11.5px;color:var(--text-faint)">live: ${e.models.slice(0, 10).map(esc).join(' · ')}</div>`
        : '');
    err.hidden = false;
  } finally {
    btn.disabled = false;
    btn.querySelector('.btn-label').textContent = 'Verify & save';
    btn.querySelector('.btn-spinner').hidden = true;
  }
}

/* ───────────────────────── sheets ───────────────────────── */

function showSheet(title, bodyHtml, footHtml) {
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = bodyHtml;
  $('sheetFoot').innerHTML = footHtml || '';
  showModal('sheetModal');
}

async function showPorts() {
  try {
    const d = await api('/ports');
    const rows = (d.ports || [])
      .map((p) => `<div class="port-row">:<span>${p}</span><button data-port="${p}">Share</button></div>`)
      .join('');
    showSheet('Listening ports', rows || '<div class="empty-hint">No TCP ports listening</div>');
    $('sheetBody').querySelectorAll('[data-port]').forEach((b) => {
      b.onclick = () => {
        hideModal('sheetModal');
        share(Number(b.dataset.port));
      };
    });
  } catch (e) {
    toast(e.message, 'err');
  }
}

function showLogs(p) {
  showSheet(`Logs · ${p.name}`, '<div class="empty-hint">loading…</div>');
  api('/processes/' + p.id + '/logs')
    .then((d) => {
      $('sheetBody').innerHTML = `<pre style="font-family:var(--mono);font-size:11.5px;color:var(--text-dim);white-space:pre-wrap;max-height:50vh;overflow:auto;margin:0">${esc(d.logs || '(no output)')}</pre>`;
    })
    .catch(() => {
      $('sheetBody').innerHTML = '<div class="empty-hint">No logs</div>';
    });
}

async function share(port) {
  toast('Opening tunnel on :' + port + '…');
  try {
    const d = await api('/share', { method: 'POST', body: { port } });
    if (!d.ok) {
      toast(d.error || 'Tunnel failed', 'err');
      return;
    }
    showSheet(
      'Public link ready',
      `<div class="link-card"><span class="lc-ico">🔗</span><div><div class="lc-label">port ${port}</div><a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url)}</a></div></div>`,
      `<button class="primary-btn" onclick="navigator.clipboard.writeText('${esc(d.url)}');this.textContent='Copied ✓'">Copy link</button>`
    );
    refreshServers();
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ───────────────────────── modal helpers ───────────────────────── */

function showModal(id) {
  $('backdrop').hidden = false;
  $(id).hidden = false;
}
function hideModal(id) {
  $(id).hidden = true;
  if (['setupModal', 'sheetModal'].every((m) => $(m).hidden)) $('backdrop').hidden = true;
}
function closeAll() {
  $('backdrop').hidden = true;
  $('setupModal').hidden = true;
  $('sheetModal').hidden = true;
}

/* ───────────────────────── toasts ───────────────────────── */

function toast(msg, kind = '') {
  const icons = { ok: '✓', err: '✗' };
  const n = el('div', 'toast ' + kind, `${kind ? `<span class="t-ico">${icons[kind]}</span>` : ''}<span>${esc(msg)}</span>`);
  $('toasts').appendChild(n);
  setTimeout(() => {
    n.style.opacity = '0';
    n.style.transform = 'translateX(10px)';
    n.style.transition = 'all .2s';
    setTimeout(() => n.remove(), 220);
  }, 3200);
}

/* ───────────────────────── wiring ───────────────────────── */

function closeMobile() {
  $('app').classList.remove('mobile-open');
}

function wire() {
  $('newChatBtn').onclick = () => {
    newSession();
    $('input').focus();
  };
  $('setupBtn').onclick = openSetup;
  $('setupClose').onclick = () => hideModal('setupModal');
  $('setupCancel').onclick = () => hideModal('setupModal');
  $('setupSave').onclick = saveSetup;
  $('sheetClose').onclick = () => hideModal('sheetModal');
  $('backdrop').onclick = closeAll;
  $('keyToggle').onclick = () => {
    const i = $('apiKeyInput');
    const show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    $('keyToggle').textContent = show ? 'hide' : 'show';
  };
  $('apiKeyInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveSetup();
  });
  $('modelInput').addEventListener('input', () => {
    if ($('modelInput').value.trim()) {
      document.querySelectorAll('.model-row').forEach((r) => r.classList.remove('sel'));
    }
  });
  $('portsBtn').onclick = showPorts;
  $('refreshProc').onclick = refreshServers;
  $('approveChip').onclick = async () => {
    const cur = state.info?.approveMode === 'ask' ? 'auto' : 'ask';
    await api('/config', { method: 'POST', body: { approveMode: cur } });
    state.info = await api('/state');
    applyState();
    toast('Approval mode: ' + cur, 'ok');
  };
  $('themeBtn').onclick = () => {
    const root = document.documentElement;
    root.dataset.theme = root.dataset.theme === 'light' ? 'reo' : 'light';
    localStorage.setItem('reo-theme', root.dataset.theme);
  };
  $('menuBtn').onclick = () => $('app').classList.toggle('mobile-open');
  $('collapseBtn').onclick = () => {
    $('app').classList.toggle('collapsed');
    $('collapseBtn').textContent = $('app').classList.contains('collapsed') ? '›' : '‹';
  };
  $('railClose').onclick = () => $('app').classList.remove('rail-open');
  $('attachBtn').onclick = () => {
    $('input').value = '/';
    $('input').focus();
  };
  $('scrollBtn').onclick = () => scrollToBottom(true);
  $('chat').addEventListener('scroll', () => {
    const c = $('chat');
    const far = c.scrollHeight - c.scrollTop - c.clientHeight > 240;
    $('scrollBtn').hidden = !far;
  });
  // global shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      e.preventDefault();
      newSession();
      $('input').focus();
    }
    if (e.key === 'Escape') closeAll();
  });
  // refresh servers periodically
  setInterval(() => {
    if (!state.streaming) refreshServers();
  }, 12000);
}

document.addEventListener('DOMContentLoaded', () => {
  wire();
  setupComposer();
  boot();
});
