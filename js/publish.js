/**
 * Local-only Publish: commit + push the site (docs) and manager repos from the browser.
 * Loaded by nav.js only on localhost; the button appears only when the local server
 * answers /api/git/status (_serve.bat inside the manager checkout, or main.pyw).
 */
import { apiUrl } from './api.js';

const LABELS = { site: 'Site (docs → GitHub Pages)', manager: 'Manager (private Python app)' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function getStatus({ fetchRemote = false } = {}) {
  const q = fetchRemote ? '?fetch=1' : '';
  const res = await fetch(apiUrl(`api/git/status${q}`), { cache: 'no-store' });
  if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return null;
  const data = await res.json();
  return data && data.ok ? data : null;
}

function css() {
  const st = document.createElement('style');
  st.textContent = `
    .pub-btn.has-work::after{content:'';display:inline-block;width:.45rem;height:.45rem;margin-left:.3rem;border-radius:50%;background:#e0913a;vertical-align:middle}
    .pub-dlg{max-width:34rem;width:calc(100% - 2rem);border:1px solid #c9d6d3;border-radius:10px;padding:.9rem 1rem;color:#14222a;background:#fff;font:14px/1.4 system-ui,sans-serif}
    .pub-dlg::backdrop{background:rgba(10,61,74,.35)}
    .pub-dlg h2{margin:0 0 .2rem;font:700 1.1rem Georgia,serif}
    .pub-repo{border-top:1px solid #dde6e4;padding:.6rem 0}
    .pub-repo h3{margin:0;font-size:.95rem}
    .pub-repo .pub-st{margin:.15rem 0;color:#5a6d72;font-size:.85rem}
    .pub-repo ul{margin:.2rem 0 .4rem;padding-left:1.1rem;max-height:8rem;overflow:auto;font:12px ui-monospace,monospace}
    .pub-repo input{width:100%;box-sizing:border-box;font:inherit;padding:.25rem .4rem;margin:.2rem 0 .4rem}
    .pub-repo .pub-res{font-size:.85rem;white-space:pre-wrap}
    .pub-repo .pub-res.err,.pub-clean .pub-res.err{color:#8b1e1e}
    .pub-repo.site{background:#f8fbfb}
    .pub-note{margin:.25rem 0 0;color:#43565b;font-size:.82rem}
    .pub-manager{margin-top:.3rem}
    .pub-clean{border-top:1px solid #dde6e4;padding:.5rem 0}
    .pub-clean summary{cursor:pointer;font-weight:700}
    .pub-clean-row{display:grid;grid-template-columns:1fr auto;gap:.1rem .5rem;align-items:center;padding:.4rem 0;border-bottom:1px dashed #e3ebe9}
    .pub-clean-row strong{grid-column:1/-1;font-size:.9rem}
    .pub-clean-row .pub-res{grid-column:1/-1;font-size:.85rem}
    .pub-clean-row input{font:inherit;padding:0 .2rem}
    .pub-acts{display:flex;gap:.5rem;justify-content:flex-end;padding-top:.5rem;border-top:1px solid #dde6e4}
    .pub-dlg button{font:inherit;padding:.25rem .7rem;border:1px solid #146377;border-radius:6px;background:#fff;color:#146377;cursor:pointer;margin-right:.35rem}
    .pub-dlg button.pub-go{background:#146377;color:#fff}
    .pub-dlg button.pub-pull{border-color:#a16207;color:#a16207}
    .pub-behind{color:#a16207}
    .pub-dlg button:disabled{opacity:.45;cursor:default}
    .pub-btn.needs-pull::after{background:#a16207}
    @media print{.pub-btn{display:none!important}}`;
  document.head.appendChild(st);
}

function repoHtml(name, p) {
  const files = p.files || [];
  const status = (p.status && p.status.label) || '';
  const unpushed = p.unpushed_count ? `${p.unpushed_count} commit(s) not pushed${p.unpushed_hint ? `: ${p.unpushed_hint}` : ''}` : '';
  const behind = p.behind_count ? `${p.behind_count} behind` : '';
  const block = p.ready || p.block_reason === status ? '' : p.block_reason || 'Nothing to push';
  const action = p.action_label || (p.needs_commit ? 'Commit & push' : 'Push');
  const branchNote =
    name === 'site' && p.publish_mode === 'merge' && p.current_branch && p.publish_branch
      ? `<p class="pub-note">Publish uses <code>${esc(p.publish_branch)}</code>. This will merge <code>${esc(p.current_branch)}</code> into it, then push.</p>`
      : '';
  const pullBtn = p.can_pull
    ? `<button type="button" class="pub-pull" data-pull>Pull ${esc(String(p.behind_count || ''))}</button>`
    : '';
  return `<section class="pub-repo ${name === 'site' ? 'site' : ''}" data-repo="${name}">
    <h3>${esc(LABELS[name] || name)}</h3>
    <p class="pub-st">${esc(status)}${behind ? ` · <b class="pub-behind">${esc(behind)}</b>` : ''}${unpushed ? ` · ${esc(unpushed)}` : ''}</p>
    ${branchNote}
    ${files.length ? `<details><summary>${files.length} changed file(s)</summary><ul>${files.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></details>` : ''}
    ${p.needs_commit ? `<label>Commit message <input type="text" value="${esc(p.message)}" placeholder="required" /></label>` : ''}
    ${pullBtn}
    <button type="button" class="pub-go"${p.ready ? '' : ' disabled'}>${esc(action)}</button>
    ${block ? `<span class="pub-st"> ${esc(block)}</span>` : ''}
    <p class="pub-res" hidden></p>
  </section>`;
}

async function openDialog(btn) {
  let dlg = document.getElementById('pub-dlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'pub-dlg';
    dlg.className = 'pub-dlg';
    document.body.appendChild(dlg);
  }
  dlg.innerHTML = '<h2>Publish</h2><p class="pub-st">Checking git status…</p>';
  if (!dlg.open) dlg.showModal();
  const data = await getStatus({ fetchRemote: true }).catch(() => null);
  if (!data) {
    dlg.innerHTML = '<h2>Publish</h2><p class="pub-st">The local server did not answer. Start it again with _serve.bat.</p><div class="pub-acts"><button type="button" data-close>Close</button></div>';
  } else {
    const site = data.repos.site;
    const manager = data.repos.manager;
    dlg.innerHTML = `<h2>Publish</h2><p class="pub-st">Commit and push from this computer. Only shown when the site runs locally.</p>
      ${site ? repoHtml('site', site) : ''}
      ${manager ? `<details class="pub-manager"><summary>Manager (private/local)</summary>${repoHtml('manager', manager)}</details>` : ''}
      <details class="pub-clean"><summary>Clean up old data</summary><div class="pub-clean-rows"><p class="pub-st">Checking…</p></div></details>
      <div class="pub-acts"><button type="button" data-refresh>Refresh</button><button type="button" data-close>Close</button></div>`;
    markButton(btn, data);
    bindCleanup(dlg, btn);
  }
  dlg.querySelector('[data-close]')?.addEventListener('click', () => dlg.close());
  dlg.querySelector('[data-refresh]')?.addEventListener('click', () => openDialog(btn));
  dlg.querySelectorAll('.pub-repo').forEach((sec) => {
    const repo = sec.dataset.repo;
    sec.querySelector('[data-pull]')?.addEventListener('click', async () => {
      if (!confirm(`Fast-forward pull ${LABELS[repo] || repo}?`)) return;
      dlg.querySelectorAll('button').forEach((b) => (b.disabled = true));
      const out = sec.querySelector('.pub-res');
      out.hidden = false;
      out.classList.remove('err');
      out.textContent = 'Pulling…';
      let result;
      try {
        const res = await fetch(apiUrl('api/git/pull'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repo }),
        });
        result = await res.json();
      } catch (e) {
        result = { ok: false, message: String(e.message || e) };
      }
      if (!result.ok) {
        out.classList.add('err');
        out.textContent = result.message || result.error || 'Pull failed';
        dlg.querySelectorAll('button').forEach((b) => (b.disabled = false));
        return;
      }
      out.textContent = result.message || 'Pulled';
      await openDialog(btn);
    });
    const go = sec.querySelector('.pub-go');
    go?.addEventListener('click', async () => {
      const message = sec.querySelector('input')?.value || '';
      const n = (data.repos[repo].files || []).length;
      const what = data.repos[repo].action_label || (n ? `Commit ${n} file(s) and push` : 'Push');
      if (!confirm(`${what} ${LABELS[repo] || repo}?`)) return;
      dlg.querySelectorAll('button').forEach((b) => (b.disabled = true));
      const out = sec.querySelector('.pub-res');
      out.hidden = false;
      out.classList.remove('err');
      out.textContent = 'Pushing…';
      let result;
      try {
        const res = await fetch(apiUrl('api/git/push'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repo, message }),
        });
        result = await res.json();
      } catch (e) {
        result = { ok: false, message: String(e.message || e) };
      }
      if (result.ok) {
        await openDialog(btn);
        const again = dlg.querySelector(`.pub-repo[data-repo="${repo}"] .pub-res`);
        if (again) {
          again.hidden = false;
          again.textContent = `Done: ${result.message || 'pushed'}`;
        }
      } else {
        out.classList.add('err');
        out.textContent = `Failed: ${result.message || result.error || 'push failed'}`;
        dlg.querySelectorAll('button').forEach((b) => (b.disabled = false));
      }
    });
  });
}

/* Clean up: each job is previewed (count + size) and runs only after a confirm. */
const CLEAN = {
  disruptions: { label: 'Past disruption snapshots', what: 'disruption files dated before', date: true },
  past_days: { label: 'Past schedule days (site data)', what: 'schedule day files dated before', date: true },
  ais: { label: 'AIS ship history (porttracker.sqlite3)', what: 'AIS rows recorded before', date: true },
  old_db: { label: 'Old AIS database (rhodesport.sqlite3, unused)', what: 'the whole file', date: false },
};
const mb = (b) => `${((b || 0) / 1e6).toFixed(b > 1e7 ? 0 : 2)} MB`;

function cleanRowHtml(job, p) {
  const c = CLEAN[job];
  const info =
    job === 'old_db' ? (p.count ? mb(p.bytes) : 'not present')
    : job === 'ais' ? `${p.count} row(s) · database ${mb(p.bytes)}`
    : `${p.count} file(s) · ${mb(p.bytes)}`;
  return `<div class="pub-clean-row" data-job="${job}">
    <strong>${esc(c.label)}</strong>
    <span class="pub-st">${c.date ? `before <input type="date" value="${esc(p.before)}" />` : ''} <span data-info>${esc(info)}</span></span>
    <button type="button" class="pub-del"${p.count ? '' : ' disabled'}>Delete…</button>
    <span class="pub-res" hidden></span>
  </div>`;
}

async function bindCleanup(dlg, btn) {
  const box = dlg.querySelector('.pub-clean-rows');
  if (!box) return;
  let data;
  try {
    data = await (await fetch(apiUrl('api/cleanup/status'), { cache: 'no-store' })).json();
  } catch {
    data = null;
  }
  if (!data || !data.ok) {
    box.innerHTML = '<p class="pub-st">Clean up is not available from this server.</p>';
    return;
  }
  box.innerHTML = Object.keys(CLEAN).filter((j) => data[j]).map((j) => cleanRowHtml(j, data[j])).join('');
  box.querySelectorAll('.pub-clean-row').forEach((row) => {
    const job = row.dataset.job;
    const input = row.querySelector('input[type=date]');
    const del = row.querySelector('.pub-del');
    input?.addEventListener('change', async () => {
      const q = new URLSearchParams({ job, before: input.value });
      const p = (await (await fetch(apiUrl(`api/cleanup/status?${q}`), { cache: 'no-store' })).json())[job];
      if (!p) return;
      const tmp = document.createElement('div');
      tmp.innerHTML = cleanRowHtml(job, p);
      row.querySelector('[data-info]').textContent = tmp.querySelector('[data-info]').textContent;
      del.disabled = !p.count;
    });
    del?.addEventListener('click', async () => {
      const c = CLEAN[job];
      const when = c.date ? ` ${input.value}` : '';
      if (!confirm(`Delete ${c.what}${when}?\n${c.label}\n\nThis cannot be undone (site files can still be restored from git until you push).`)) return;
      del.disabled = true;
      const out = row.querySelector('.pub-res');
      out.hidden = false;
      out.textContent = 'Deleting…';
      let r;
      try {
        r = await (
          await fetch(apiUrl('api/cleanup'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ job, before: input ? input.value : '' }),
          })
        ).json();
      } catch (e) {
        r = { ok: false, message: String(e.message || e) };
      }
      if (!r.ok) {
        out.classList.add('err');
        out.textContent = `Failed: ${r.message || r.error}`;
        del.disabled = false;
        return;
      }
      await openDialog(btn); // git status changes after deleting site files
      const d = dlg.querySelector('.pub-clean');
      if (d) d.open = true;
      setTimeout(() => {
        const res = dlg.querySelector(`.pub-clean-row[data-job="${job}"] .pub-res`);
        if (res) {
          res.hidden = false;
          res.textContent = `Done: ${r.message}`;
        }
      }, 400);
    });
  });
}

function markButton(btn, data) {
  const repos = Object.values(data.repos || {});
  const work = repos.some((p) => p.needs_push);
  const pull = repos.some((p) => p.can_pull || p.needs_pull);
  btn.classList.toggle('has-work', work || pull);
  btn.classList.toggle('needs-pull', pull);
  if (pull) {
    const bits = repos.filter((p) => p.behind_count).map((p) => `${p.behind_count} behind`);
    btn.title = `Needs pull — ${bits.join(' · ') || 'updates on origin'}`;
  } else {
    btn.title = work ? 'Publish: there are changes to commit or push' : 'Publish: everything is pushed';
  }
}

export async function initPublish() {
  // Startup: fetch remotes (no working-tree change) and surface behind.
  const data = await getStatus({ fetchRemote: true }).catch(() => null);
  if (!data) return;
  css();
  const nav = document.querySelector('.app-nav');
  if (!nav) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-about pub-btn';
  btn.textContent = 'Publish';
  markButton(btn, data);
  btn.addEventListener('click', () => openDialog(btn));
  const about = nav.querySelector('#about-btn');
  nav.insertBefore(btn, about || null);
  const bits = [];
  for (const [name, p] of Object.entries(data.repos || {})) {
    if (p.behind_count) bits.push(`${LABELS[name] || name}: ${p.behind_count} behind`);
  }
  if (bits.length) {
    console.info('Needs pull —', bits.join(' · '));
    try {
      const tip = document.createElement('div');
      tip.className = 'pub-boot-tip';
      tip.textContent = `Needs pull — ${bits.join(' · ')}`;
      tip.style.cssText = 'position:fixed;bottom:1rem;right:1rem;z-index:80;background:#fff8e8;border:1px solid #a16207;color:#5c3d0a;padding:.45rem .7rem;border-radius:8px;font:13px/1.3 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.12);max-width:22rem';
      tip.addEventListener('click', () => tip.remove());
      document.body.appendChild(tip);
      setTimeout(() => tip.remove(), 8000);
    } catch (_) {}
  }
}
