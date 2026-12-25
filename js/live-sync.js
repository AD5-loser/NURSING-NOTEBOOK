/* Optional hybrid live sync: keeps data.js instant fallback, overlays published Firestore content when available. */
import { loadPublishedCatalog } from './firebase-db.js';

function esc(t) {
  return String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function buildProgramFromFirestore(years, subjects, papers) {
  if (!years.length || !subjects.length) return null;
  const papersBySubj = {};
  for (const p of papers) {
    const code = p.subjectCode;
    const yr = String(p.examYear);
    if (!papersBySubj[code]) papersBySubj[code] = {};
    if (!papersBySubj[code][yr]) papersBySubj[code][yr] = [];
    papersBySubj[code][yr].push({ t: p.type, s: p.set || '', l: p.driveLink });
  }
  Object.values(papersBySubj).forEach((byYear) => {
    Object.values(byYear).forEach((list) => {
      list.sort((a, b) => (a.t !== 'Written') - (b.t !== 'Written') || a.s.localeCompare(b.s));
    });
  });

  return years.map((y) => ({
    label: y.label,
    subjects: subjects
      .filter((s) => s.yearId === y.id)
      .map((s) => ({
        name: s.name,
        code: s.code,
        ...(s.isNew ? { new: true } : {}),
        papers: papersBySubj[s.code] || {},
      })),
  }));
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
