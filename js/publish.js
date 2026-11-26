/**
 * Local-only Publish: commit + push the site (docs) and manager repos from the browser.
 * Loaded by nav.js only on localhost; the button appears only when the local server
 * answers /api/git/status (_serve.bat inside the manager checkout, or main.pyw).
 */
import { apiUrl } from './api.js';

const LABELS = { site: 'Site (docs → GitHub Pages)', manager: 'Manager (Python app)' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function getStatus() {
  const res = await fetch(apiUrl('api/git/status'), { cache: 'no-store' });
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
    .pub-repo .pub-res.err{color:#8b1e1e}
    .pub-acts{display:flex;gap:.5rem;justify-content:flex-end;padding-top:.5rem;border-top:1px solid #dde6e4}
    .pub-dlg button{font:inherit;padding:.25rem .7rem;border:1px solid #146377;border-radius:6px;background:#fff;color:#146377;cursor:pointer}
    .pub-dlg button.pub-go{background:#146377;color:#fff}
    .pub-dlg button:disabled{opacity:.45;cursor:default}
    @media print{.pub-btn{display:none!important}}`;
  document.head.appendChild(st);
}

function repoHtml(name, p) {
  const files = p.files || [];
  const status = (p.status && p.status.label) || '';
  const unpushed = p.unpushed_count ? `${p.unpushed_count} commit(s) not pushed${p.unpushed_hint ? `: ${p.unpushed_hint}` : ''}` : '';
  const block = p.ready || p.block_reason === status ? '' : p.block_reason || 'Nothing to push';
  return `<section class="pub-repo" data-repo="${name}">
    <h3>${esc(LABELS[name] || name)}</h3>
    <p class="pub-st">${esc(status)}${unpushed ? ` · ${esc(unpushed)}` : ''}</p>
    ${files.length ? `<details><summary>${files.length} changed file(s)</summary><ul>${files.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></details>` : ''}
    ${p.needs_commit ? `<label>Commit message <input type="text" value="${esc(p.message)}" placeholder="required" /></label>` : ''}
    <button type="button" class="pub-go"${p.ready ? '' : ' disabled'}>${p.needs_commit ? 'Commit & push' : 'Push'}</button>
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
  const data = await getStatus().catch(() => null);
  if (!data) {
    dlg.innerHTML = '<h2>Publish</h2><p class="pub-st">The local server did not answer. Start it again with _serve.bat.</p><div class="pub-acts"><button type="button" data-close>Close</button></div>';
  } else {
    dlg.innerHTML = `<h2>Publish</h2><p class="pub-st">Commit and push from this computer. Only shown when the site runs locally.</p>
      ${Object.entries(data.repos).map(([n, p]) => repoHtml(n, p)).join('')}
      <div class="pub-acts"><button type="button" data-refresh>Refresh</button><button type="button" data-close>Close</button></div>`;
    markButton(btn, data);
  }
  dlg.querySelector('[data-close]')?.addEventListener('click', () => dlg.close());
  dlg.querySelector('[data-refresh]')?.addEventListener('click', () => openDialog(btn));
  dlg.querySelectorAll('.pub-repo').forEach((sec) => {
    const go = sec.querySelector('.pub-go');
    go?.addEventListener('click', async () => {
      const repo = sec.dataset.repo;
      const message = sec.querySelector('input')?.value || '';
      const n = (data.repos[repo].files || []).length;
      const what = n ? `Commit ${n} file(s) and push` : 'Push';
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

function markButton(btn, data) {
  const work = Object.values(data.repos).some((p) => p.needs_push);
  btn.classList.toggle('has-work', work);
  btn.title = work ? 'Publish: there are changes to commit or push' : 'Publish: everything is pushed';
}

export async function initPublish() {
  const data = await getStatus().catch(() => null);
  if (!data) return;
  css();
  const nav = document.querySelector('.app-nav');
  if (!nav) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-about pub-btn';
  btn.textContent = 'Publish';
  btn.style.width = 'auto';
  btn.style.padding = '0 .5rem';
  markButton(btn, data);
  btn.addEventListener('click', () => openDialog(btn));
  const about = nav.querySelector('#about-btn');
  nav.insertBefore(btn, about || null);
}
