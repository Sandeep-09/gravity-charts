import { resolveColor } from '../chart/theme-roles.js';
import { icon } from '../icons.js';
import { escapeHTML, store } from '../util.js';
import { openDialog, toast } from './popover.js';
import { loadRegistry, registry } from '../chart/indicators.js';
import { registerDrawingExtension, unregisterDrawingExtension } from '../chart/drawings.js';
import { indicatorDefinition } from '../indicators/extensions.js';
import { filterBuildHistory } from './agent-history.js';
import { previousExtensionVersion } from './agent-versions.js';
import { connectionView, requestErrorText, OFFLINE_RETRY_MS, READ_TIMEOUT_MS, WRITE_TIMEOUT_MS } from './agent-connection.js';

const terminal = new Set(['ready', 'failed', 'cancelled', 'interrupted']);
const label = status => ({ queued: 'Queued', running: 'Building', validating: 'Checking', ready: 'Ready', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' })[status] || status;
const esc = escapeHTML;
const when = value => { const n = typeof value === 'number' ? value : Date.parse(value); return Number.isFinite(n) ? new Date(n).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };
const pullRequestUrl = value => typeof value === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(value) ? value : null;

export class Agents {
  constructor(app) {
    this.app = app; this.jobs = []; this.providers = []; this.extensions = []; this.applied = new Map();
    this.notified = new Set(store.get('agentNotified', [])); this.read = new Set(store.get('agentRead', []));
    this.selection = null; this.historyQuery = ''; this.offline = ''; this.loaded = false; this.refreshing = false; this.manual = false; this.retryAt = 0;
  }
  async request(path, body) {
    const write = body !== undefined;
    let response, data;
    try {
      response = await fetch('/api/agents/' + path, { cache: 'no-store', signal: AbortSignal.timeout(write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS), ...(write ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      data = await response.json().catch(error => { if (error.name === 'TimeoutError' || error.name === 'AbortError') throw error; return {}; });
    } catch (error) { throw new Error(requestErrorText(error, write)); }
    if (!response.ok) throw new Error(data.error?.message || data.error || `Agent service returned ${response.status}`);
    return data;
  }
  async initialize() {
    this.extensions = store.get('agentExtensions', []);
    try { await this.applyExtensions(); } catch { this.extensions = []; }
    // A disconnected optional worker must never delay the first market chart.
    this.refresh();
    this.timer = setInterval(() => { if (this.offline && Date.now() < this.retryAt) return; if (!document.hidden || this.jobs.some(j => !terminal.has(j.status))) this.refresh(); }, 3000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.refresh(); });
  }
  async refresh({ manual = false } = {}) {
    if (manual) this.manual = true;
    if (this.refreshing) { this.renderConnection(); return; }
    this.refreshing = true; this.renderConnection();
    try {
      const [p, j, e] = await Promise.all([this.request('providers'), this.request('jobs'), this.request('extensions')]);
      this.providers = p.providers || []; this.jobs = j.jobs || []; this.extensions = e.extensions || [];
      await this.applyExtensions(); store.set('agentExtensions', this.extensions); this.offline = ''; this.loaded = true;
      for (const job of this.jobs) {
        if (terminal.has(job.status) && !this.notified.has(job.id)) {
          this.notified.add(job.id);
          const message = job.status === 'ready' ? job.mode === 'source' ? 'Your app change is ready to review on GitHub.' : `${job.manifest?.name || 'Your build'} is ${job.activated ? 'available on your chart' : 'ready to preview'}.` : `Build ${label(job.status).toLowerCase()}: ${job.error || 'Open Agents for details.'}`;
          toast(esc(message));
          if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('Gravity build update', { body: message, tag: 'gravity-' + job.id });
        }
      }
      store.set('agentNotified', [...this.notified].slice(-500));
    } catch (error) { this.offline = requestErrorText(error); this.retryAt = Date.now() + OFFLINE_RETRY_MS; }
    finally { this.refreshing = false; this.manual = false; this.updateBadge(); this.renderHistory(); this.renderDetail(); this.renderConnection(); }
  }
  async applyExtensions() {
    if (!this.extensions.length && !this.applied.size) return;
    await loadRegistry();
    const active = new Set();
    this.extensionErrors = [];
    for (const entry of this.extensions) {
      if (Object.hasOwn(entry, 'manifest') && !entry.manifest) continue;
      const manifest = entry.manifest || entry; const id = manifest.id;
      if (!id) continue;
      active.add(id);
      try {
      const signature = JSON.stringify(manifest);
      if (this.applied.get(id)?.signature === signature) continue;
      const previous = this.applied.get(id);
      if (previous && previous.kind !== manifest.kind) this.unregister(id, previous.kind);
      if (manifest.kind === 'drawing') registerDrawingExtension(manifest);
      else if (manifest.kind === 'indicator') {
        const reg = registry();
        if (reg[id] && !reg[id].custom) throw new Error('An extension cannot replace a built-in indicator.');
        reg[id] = { ...indicatorDefinition(manifest), custom: true };
        for (const ch of this.app.charts) for (const instance of ch.inds.list) if (instance.id === id) { instance.def = reg[id]; ch.inds.compute(instance); ch.layout(); ch.legend.render(); ch.invalidate(); }
      }
      this.applied.set(id, { signature, kind: manifest.kind });
      } catch (error) { this.extensionErrors.push(`${manifest.name || id}: ${error.message}`); }
    }
    for (const [id, entry] of this.applied) if (!active.has(id)) {
      this.unregister(id, entry.kind);
      this.applied.delete(id);
    }
    this.app.renderDrawbar?.();
  }
  unregister(id, kind) {
    if (kind === 'drawing') {
      unregisterDrawingExtension(id);
      if (this.app.tool === id) this.app.setTool('cursor');
    } else {
      if (registry()[id]?.custom) delete registry()[id];
      for (const ch of this.app.charts) for (const instance of [...ch.inds.list]) if (instance.id === id) ch.inds.remove(instance.uid);
    }
  }
  unread() { return this.jobs.filter(j => terminal.has(j.status) && !this.read.has(j.id)).length; }
  updateBadge() {
    for (const button of document.querySelectorAll('[data-open-agents]')) {
      const count = this.unread(), running = this.jobs.filter(j => !terminal.has(j.status)).length;
      let badge = button.querySelector('.agents-badge');
      if (!badge) { badge = document.createElement('span'); badge.className = 'agents-badge'; button.append(badge); }
      badge.textContent = count || running || ''; badge.hidden = !count && !running;
      button.classList.toggle('has-agent-job', !!running);
    }
  }
  open() {
    if (this.dialog) { this.dialog.el.querySelector('textarea')?.focus(); return; }
    this.dialog = openDialog((el, close) => {
      el.classList.add('agents-dialog'); el.setAttribute('aria-label', 'Build with an agent');
      el.innerHTML = `<div class="agents-head"><div><h2>Build with an agent</h2><p>Your ideas, built into your charts.</p></div><button class="btn" data-close aria-label="Close Agents">${icon('x', 18, 1.8)}</button></div>
        <div class="agents-connection"><span role="status"></span><button class="btn" type="button" data-retry-connection hidden>Retry now</button></div><div class="agents-layout"><section class="agents-compose"><form>
          <label for="agent-prompt">What should we build next?</label><textarea id="agent-prompt" name="prompt" rows="5" maxlength="8000" placeholder="Create a rectangle I can resize from every edge and corner. Extend it to the right." required></textarea>
          <div class="agents-examples"><button type="button" data-example="Create a rectangle tool called Expandable zone. I can resize it in all directions. Extend it to the right. Use a blue border and a subtle blue fill.">Expandable rectangle</button><button type="button" data-example="Create a 20-period EMA indicator with a configurable period and a blue line on the price chart.">Custom EMA</button><button type="button" data-example="Create a volume delta histogram in its own pane using captured buy volume minus sell volume.">Delta histogram</button></div>
          <label class="agents-kind">Build type<select name="mode" aria-label="Build type"><option value="extension">Drawing or indicator</option><option value="source">App change · GitHub pull request</option></select></label>
          <div class="agents-options"><label>Agent<select name="provider" aria-label="Agent"></select></label><label>Model<input name="model" maxlength="120" placeholder="Provider default" aria-label="Model"></label></div>
          <label class="agents-check"><input type="checkbox" name="autoActivate" checked> Add to My tools or My indicators when ready</label>
          <div class="agents-compose-foot"><button class="btn primary" type="submit">Build it</button><button class="btn" type="button" data-notifications>Enable notifications</button></div>
          <p class="agents-form-error" role="alert"></p></form><div class="agents-history-head"><h3>Build history</h3><button class="btn" data-refresh aria-label="Refresh builds">${icon('refresh-cw', 14, 1.8)}</button></div><input class="agents-history-search" type="search" aria-label="Search builds by extension name, request text or provider" placeholder="Search name, request or provider"><div class="agents-history" aria-label="Build history"></div></section>
          <section class="agents-detail" aria-label="Build details"></section></div>`;
      el.querySelector('[data-close]').onclick = close;
      const form = el.querySelector('form');
      this.populateProviders();
      const provider = form.elements.provider; provider.value = store.get('agentProvider', '') || provider.value;
      if (!provider.value) provider.value = [...provider.options].find(o => !o.disabled)?.value || '';
      provider.onchange = () => { store.set('agentProvider', provider.value); form.elements.model.value = ''; };
      form.elements.mode.onchange = () => { this.populateProviders(); form.querySelector('.agents-check').hidden = form.elements.mode.value === 'source'; this.renderConnection(); };
      for (const button of el.querySelectorAll('[data-example]')) button.onclick = () => { form.elements.prompt.value = button.dataset.example; form.elements.prompt.focus(); };
      el.querySelector('[data-refresh]').onclick = () => this.refresh({ manual: true });
      el.querySelector('[data-retry-connection]').onclick = () => this.refresh({ manual: true });
      const historySearch = el.querySelector('.agents-history-search');
      historySearch.value = this.historyQuery;
      historySearch.oninput = () => { this.historyQuery = historySearch.value; this.renderHistory(); };
      el.querySelector('[data-notifications]').onclick = async e => {
        if (typeof Notification === 'undefined') { e.currentTarget.textContent = 'Notifications unavailable'; return; }
        const permission = await Notification.requestPermission(); e.currentTarget.textContent = permission === 'granted' ? 'Notifications enabled' : 'In-app alerts enabled';
      };
      form.onsubmit = async event => {
        event.preventDefault(); const submit = form.querySelector('[type=submit]'), error = form.querySelector('[role=alert]');
        const prompt = form.elements.prompt.value.trim(); if (!prompt) return;
        submit.disabled = true; error.textContent = '';
        try {
          const result = await this.request('jobs', { prompt, provider: provider.value, model: form.elements.model.value.trim() || undefined, mode: form.elements.mode.value, autoActivate: form.elements.mode.value === 'extension' && form.elements.autoActivate.checked });
          this.selection = (result.job || result).id; form.elements.prompt.value = ''; await this.refresh();
        } catch (e) { error.textContent = e.message; }
        finally { submit.disabled = false; }
      };
      this.renderHistory(); this.renderDetail(); this.renderConnection();
    }, { width: 1020, onClose: () => { this.dialog = null; } });
    // openDialog calls its builder before assigning this.dialog.
    this.populateProviders(); this.renderConnection(); this.renderHistory(); this.renderDetail(); this.refresh();
    this.dialog.el.querySelector('textarea').focus();
  }
  populateProviders() {
    const select = this.dialog?.el.querySelector('[name=provider]'); if (!select) return;
    const source = this.dialog.el.querySelector('[name=mode]').value === 'source';
    const prior = select.value || store.get('agentProvider', '');
    select.innerHTML = this.providers.map(p => { const available = p.available && (!source || p.sourceAvailable); return `<option value="${esc(p.id)}"${available ? '' : ' disabled'}>${esc(p.name || p.id)}${available ? '' : ' · unavailable'}</option>`; }).join('');
    if ([...select.options].some(o => o.value === prior && !o.disabled)) select.value = prior;
    else select.value = [...select.options].find(o => !o.disabled)?.value || '';
  }
  renderConnection() {
    const el = this.dialog?.el; if (!el) return;
    const source = el.querySelector('[name=mode]').value === 'source';
    const available = this.providers.some(p => p.available && (!source || p.sourceAvailable));
    const status = el.querySelector('.agents-connection');
    const notes = this.extensionErrors?.join(' · ') || (source && !available ? this.providers.find(p => p.id === 'codex')?.sourceReason || 'App changes need a configured GitHub source checkout on the worker.' : '');
    const view = connectionView({ offline: this.offline, loaded: this.loaded, refreshing: this.refreshing, manual: this.manual, notes });
    const message = status.querySelector('[role=status]'), retry = status.querySelector('[data-retry-connection]');
    status.hidden = !view.text; status.classList.toggle('is-offline', !!this.offline);
    if (message.textContent !== view.text) message.textContent = view.text; // Avoid repeat announcements.
    retry.hidden = !view.retry; retry.setAttribute('aria-disabled', String(view.busy));
    const signature = JSON.stringify(this.providers) + source;
    if (this.providerSignature !== signature) { this.providerSignature = signature; this.populateProviders(); }
    el.querySelector('[type=submit]').disabled = !!this.offline || !available;
  }
  renderHistory() {
    const host = this.dialog?.el.querySelector('.agents-history'); if (!host) return;
    if (!this.jobs.length) { host.innerHTML = '<p class="agents-empty">Your builds will appear here. You can keep charting while an agent works.</p>'; return; }
    const jobs = filterBuildHistory(this.jobs, this.historyQuery);
    if (!jobs.length) { host.innerHTML = '<p class="agents-empty" role="status">No builds match your search. Clear the search to see all builds.</p>'; return; }
    host.innerHTML = jobs.sort((a,b) => (Number(b.createdAt) || Date.parse(b.createdAt)) - (Number(a.createdAt) || Date.parse(a.createdAt))).map(j => `<button class="agents-job${j.id === this.selection ? ' selected' : ''}" data-job="${esc(j.id)}"><span class="agents-job-name">${esc(j.manifest?.name || j.prompt?.slice(0,75) || 'Build')}</span><span class="agents-job-status" data-state="${esc(j.status)}">${esc(label(j.status))}</span><span class="agents-job-meta">${esc(j.provider)} · ${esc(when(j.createdAt))}</span></button>`).join('');
    host.querySelectorAll('[data-job]').forEach(b => b.onclick = () => { this.selection = b.dataset.job; this.read.add(this.selection); store.set('agentRead', [...this.read].slice(-500)); this.updateBadge(); this.renderHistory(); this.renderDetail(); });
  }
  renderDetail() {
    const host = this.dialog?.el.querySelector('.agents-detail'); if (!host) return;
    const job = this.jobs.find(j => j.id === this.selection) || this.jobs[0];
    if (!job) { host.innerHTML = `<div class="agents-welcome">${icon('square', 40, 1)}<h3>Make the chart work your way.</h3><p>Describe a drawing tool or a calculated indicator. Choose your agent, follow its progress, and try the result here.</p><p class="agents-subtle">Completed builds stay in your library across reloads.</p></div>`; return; }
    const manifest = job.manifest, active = manifest && this.extensions.find(e => e.manifest && e.manifest.id === manifest.id);
    const installed = active && JSON.stringify(active.manifest) === JSON.stringify(manifest);
    const previousVersion = previousExtensionVersion(active);
    const detailSignature = JSON.stringify({ job, active, root: this.app.active?.s.root });
    if (this.detailSignature === detailSignature && host.childElementCount) return;
    this.detailSignature = detailSignature;
    const isTerminal = terminal.has(job.status), pr = pullRequestUrl(job.pullRequestUrl);
    host.innerHTML = `<div class="agents-detail-title"><h3>${esc(manifest?.name || 'Build details')}</h3><span class="agents-job-status" data-state="${esc(job.status)}">${esc(label(job.status))}</span></div><p class="agents-request">${esc(job.prompt || '')}</p>
      <div class="agents-progress" aria-label="Build progress">${['queued','running','validating','ready'].map((s,i) => `<span class="${['queued','running','validating','ready'].indexOf(job.status) >= i ? 'done' : ''}">${['Queued','Building','Checking','Ready'][i]}</span>`).join('')}</div>
      ${job.error ? `<p class="agents-build-error" role="alert">${esc(job.error)}</p>` : ''}
      ${manifest ? `<canvas class="agents-preview" width="760" height="300" aria-label="Extension preview"></canvas><p class="agents-subtle">${manifest.kind === 'drawing' ? 'Drawing preview · drag the actual tool on your chart to use it.' : 'Preview uses the active chart’s available bars.'}</p>` : `<p class="agents-empty">${pr ? job.status === 'ready' ? 'The change passed its checks and is ready for review. Your live chart has not been changed.' : 'The pull request contains this build and its check results. Your live chart has not been changed.' : isTerminal ? 'This build did not produce a result. You can retry it.' : 'The agent is working in the background. You can close this panel.'}</p>`}
      ${pr ? `<p><a class="btn" href="${esc(pr)}" target="_blank" rel="noopener noreferrer">Open pull request</a></p>` : ''}
      <div class="agents-actions">${!isTerminal ? '<button class="btn" data-cancel>Cancel build</button>' : ''}${job.status !== 'ready' && isTerminal ? '<button class="btn" data-retry>Retry build</button>' : ''}${manifest && job.status === 'ready' ? `<button class="btn primary" data-use>${installed ? (manifest.kind === 'drawing' ? 'Use tool' : 'Add to chart') : 'Install this version'}</button>` : ''}${previousVersion ? '<button class="btn" data-rollback>Previous version</button>' : ''}${active ? '<button class="btn" data-disable>Disable extension</button>' : ''}</div>
      <p class="agents-subtle">${esc(job.provider || '')}${job.model ? ' · ' + esc(job.model) : ''} · ${esc(when(job.createdAt))}</p><p class="agents-action-error" role="alert"></p>`;
    const perform = action => async event => { const button = event.currentTarget; button.disabled = true; try { await action(); this.detailSignature = ''; await this.refresh(); } catch (error) { host.querySelector('.agents-action-error').textContent = error.message; } finally { button.disabled = false; } };
    const bind = (selector, action) => { const b = host.querySelector(selector); if (b) b.onclick = perform(action); };
    bind('[data-cancel]', () => this.request(`jobs/${encodeURIComponent(job.id)}/cancel`, {}));
    bind('[data-retry]', async () => { const r = await this.request(`jobs/${encodeURIComponent(job.id)}/retry`, {}); this.selection = (r.job || r).id; });
    bind('[data-rollback]', () => this.request(`extensions/${encodeURIComponent(manifest.id)}/rollback`, { version: previousVersion }));
    bind('[data-disable]', () => this.request(`extensions/${encodeURIComponent(manifest.id)}/rollback`, { version: 0 }));
    bind('[data-use]', async () => {
      if (!installed) { await this.request(`jobs/${encodeURIComponent(job.id)}/activate`, {}); await this.refresh(); }
      if (manifest.kind === 'drawing') { this.app.setTool(manifest.id); this.dialog.close(); }
      else if (this.app.active) { const instance = this.app.active.inds.add(manifest.id); if (!instance) throw new Error('This chart has reached its indicator limit. Remove one and try again.'); this.app.renderTicker(); this.dialog.close(); }
    });
    if (manifest) this.drawPreview(host.querySelector('canvas'), manifest);
  }
  drawPreview(canvas, manifest) {
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
    const css = getComputedStyle(document.documentElement); const color = token => css.getPropertyValue(token).trim();
    ctx.fillStyle = color('--bg-page') || '#101014'; ctx.fillRect(0,0,w,h);
    ctx.strokeStyle = color('--border-strong') || '#333'; ctx.lineWidth = 1;
    for (let y=50;y<h;y+=50) { ctx.beginPath(); ctx.moveTo(0,y+.5); ctx.lineTo(w,y+.5); ctx.stroke(); }
    if (manifest.kind === 'drawing') {
      const x0=150,y0=70,x1=560,y1=225,s=manifest.style || {};
      ctx.strokeStyle=s.color || '#7aa2f7';ctx.lineWidth=s.width || 2;ctx.fillStyle=s.fill || s.color || '#7aa2f7';ctx.globalAlpha=s.fillAlpha ?? .12;ctx.fillRect(manifest.extendLeft?0:x0,y0,(manifest.extendRight?w:x1)-(manifest.extendLeft?0:x0),y1-y0);ctx.globalAlpha=1;ctx.strokeRect(x0,y0,x1-x0,y1-y0);
      for (const [x,y] of [[x0,y0],[(x0+x1)/2,y0],[x1,y0],[x1,(y0+y1)/2],[x1,y1],[(x0+x1)/2,y1],[x0,y1],[x0,(y0+y1)/2]]) {ctx.fillStyle=color('--bg')||'#121214';ctx.fillRect(x-5,y-5,10,10);ctx.strokeRect(x-5,y-5,10,10);}
      return;
    }
    try {
      const chart=this.app.active,bars=chart?.bars.slice(-400)||[],def=indicatorDefinition(manifest),result=def.compute({bars,inputs:Object.fromEntries((def.inputs||[]).map(i=>[i.name,i.default])),tick:chart?.tick||.25,symbol:chart?.s.root});
      const plots=result.plots||[],values=plots.flatMap(p=>Array.from(p.values).filter(Number.isFinite));
      if (!values.length) {ctx.fillStyle=color('--text-muted')||'#aaa';ctx.font='18px sans-serif';ctx.fillText('Waiting for chart data',28,55);return;}
      const lo=Math.min(...values),hi=Math.max(...values),range=hi-lo||1;
      for (const plot of plots) {ctx.strokeStyle=resolveColor(plot.color)||'#7aa2f7';ctx.lineWidth=2;ctx.beginPath();let gap=true;for(let i=0;i<plot.values.length;i++){const v=plot.values[i];if(!Number.isFinite(v)){gap=true;continue;}const x=20+i/(Math.max(1,bars.length-1))*(w-40),y=h-25-(v-lo)/range*(h-50);if(gap)ctx.moveTo(x,y);else ctx.lineTo(x,y);gap=false;}ctx.stroke();}
    } catch(error) {ctx.fillStyle=color('--text-muted')||'#aaa';ctx.font='16px sans-serif';ctx.fillText(String(error.message).slice(0,80),20,40);}
  }
}
