/* Optional hybrid live sync: keeps data.js instant fallback, overlays published Firestore content when available. */
import { loadPublishedCatalog } from './firebase-db.js';

function esc(t) {
  return String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function buildProgramFromFirestore(years, subjects, papers) {
  const base = (typeof window.PROGRAM !== 'undefined' && Array.isArray(window.PROGRAM))
    ? JSON.parse(JSON.stringify(window.PROGRAM))
    : [];

  if (!years.length && !subjects.length && !papers.length) return base.length ? base : null;

  const yearIndex = new Map();
  base.forEach((y, i) => yearIndex.set(y.label.trim().toLowerCase(), i));

  // Merge academic years from Firestore
  years.forEach((y) => {
    const key = String(y.label || '').trim().toLowerCase();
    if (!key) return;
    if (!yearIndex.has(key)) {
      yearIndex.set(key, base.length);
      base.push({ label: y.label, subjects: [] });
    }
  });

  // Build map from yearId -> label for linking subjects/papers
  const yearIdToLabel = {};
  years.forEach((y) => { yearIdToLabel[y.id] = y.label; });

  const findSubject = (code) => {
    const upper = String(code || '').trim().toUpperCase();
    for (const y of base) {
      const s = y.subjects.find((x) => String(x.code || '').trim().toUpperCase() === upper);
      if (s) return s;
    }
    return null;
  };

  // Merge subjects from Firestore (preserving static papers)
  subjects.forEach((s) => {
    const existing = findSubject(s.code);
    if (existing) {
      if (s.name) existing.name = s.name;
      if (s.category) existing.category = s.category;
      if (typeof s.isNew === 'boolean') existing.new = s.isNew;
      return;
    }
    const label = yearIdToLabel[s.yearId] || '';
    const yi = label ? yearIndex.get(label.trim().toLowerCase()) : undefined;
    const targetYear = yi !== undefined ? base[yi] : base[0];
    if (targetYear) {
      targetYear.subjects.push({
        name: s.name || s.code,
        code: s.code,
        ...(s.category ? { category: s.category } : {}),
        ...(s.isNew ? { new: true } : {}),
        papers: {},
      });
    }
  });

  // Merge papers from Firestore (deduplicating by type + set + link)
  papers.forEach((p) => {
    const yr = String(p.examYear);
    let subj = findSubject(p.subjectCode);
    if (!subj) {
      const label = yearIdToLabel[p.yearId] || '';
      const yi = label ? yearIndex.get(label.trim().toLowerCase()) : undefined;
      const targetYear = yi !== undefined ? base[yi] : base[0];
      if (!targetYear) return;
      subj = { name: p.subjectName || p.subjectCode, code: p.subjectCode, papers: {} };
      targetYear.subjects.push(subj);
    }
    if (!subj.papers) subj.papers = {};
    if (!subj.papers[yr]) subj.papers[yr] = [];
    const setVal = p.set || '';
    const dupIdx = subj.papers[yr].findIndex((x) => x.t === p.type && (x.s || '') === setVal);
    const entry = { t: p.type, s: setVal, l: p.driveLink };
    if (dupIdx >= 0) subj.papers[yr][dupIdx] = entry;
    else subj.papers[yr].push(entry);
    subj.papers[yr].sort((a, b) => (a.t !== 'Written') - (b.t !== 'Written') || a.s.localeCompare(b.s));
  });

  return base;
}

function renderNotices(notices) {
  const host = document.getElementById('live-notices');
  if (!host) return;
  if (!notices.length) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = notices
    .map(
      (n) => `<div class="notice notice-${esc(n.type || 'info')}">
        <strong>${esc(n.title)}</strong>
        <p>${esc(n.body)}</p>
        ${n.linkUrl ? `<a href="${esc(n.linkUrl)}" target="_blank" rel="noopener noreferrer">Learn more →</a>` : ''}
      </div>`
    )
    .join('');
}

function renderResources(resources) {
  const host = document.getElementById('live-resources');
  if (!host) return;
  if (!resources.length) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = `<h2 class="sec">Study Resources</h2>
    <div class="res-grid">${resources
      .map(
        (r) => `<a class="res-card" data-resource-id="${esc(r.id)}" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">
          <span class="pill nw">${esc(r.category)}</span>
          <b>${esc(r.title)}</b>
          ${r.description ? `<small>${esc(r.description)}</small>` : ''}
        </a>`
      )
      .join('')}</div>`;
}

async function syncLiveContent() {
  try {
    const catalog = await loadPublishedCatalog();
    window.NNB_LIVE_NOTICES = catalog.announcements || [];
    window.NNB_LIVE_RESOURCES = catalog.resources || [];

    const liveProgram = buildProgramFromFirestore(
      catalog.academicYears || [],
      catalog.subjects || [],
      catalog.papers || []
    );
    if (liveProgram && liveProgram.some((y) => y.subjects.length)) {
      window.LIVE_PROGRAM = liveProgram;
      if (typeof window.nnbApplyLiveData === 'function') {
        window.nnbApplyLiveData(liveProgram);
      }
    }
    renderNotices(window.NNB_LIVE_NOTICES);
    renderResources(window.NNB_LIVE_RESOURCES);
  } catch (err) {
    // Silent fallback to static data.js so visitors never see broken content
    console.warn('Live sync skipped, using static archive:', err?.message || err);
  }
}

window.nnbRenderLiveExtras = () => {
  renderNotices(window.NNB_LIVE_NOTICES || []);
  renderResources(window.NNB_LIVE_RESOURCES || []);
};

syncLiveContent();
