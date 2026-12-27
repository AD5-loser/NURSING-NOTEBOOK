import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import { getFirebase, isAuthorizedAdmin, AUTHORIZED_ADMIN_EMAIL } from './firebase-config.js';
import {
  adminFetchAll,
  savePaper,
  deletePaper,
  saveResource,
  deleteResource,
  saveSubject,
  deleteSubject,
  saveAcademicYear,
  deleteAcademicYear,
  saveAnnouncement,
  deleteAnnouncement,
  seedFromStaticProgram,
  listAllStudentProgress,
} from './firebase-db.js';

const $ = (id) => document.getElementById(id);
const esc = (t) =>
  String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Normalize 127.0.0.1 -> localhost so Firebase Auth redirect domain matches
const standaloneUrl = new URL(window.location.href);
if (standaloneUrl.hostname === '127.0.0.1') {
  standaloneUrl.hostname = 'localhost';
  window.location.replace(standaloneUrl.toString());
}

let fb = null;
let state = {
  tab: 'overview',
  data: {
    academicYears: [],
    subjects: [],
    papers: [],
    resources: [],
    announcements: [],
    activityLogs: [],
    analyticsDaily: [],
    analyticsSubjects: [],
  },
  filters: {
    paperSearch: '',
    paperYear: '',
    paperStatus: '',
    resourceSearch: '',
    resourceCategory: '',
  },
  confirmCallback: null,
};

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(window._admToast);
  window._admToast = setTimeout(() => t.classList.remove('show'), 2200);
}

function showAuthError(msg, showBrowserLink = false) {
  const el = $('authMessage');
  el.textContent = msg;
  el.classList.remove('hidden');
  if (showBrowserLink) {
    const a = $('openInBrowserLink');
    a.href = standaloneUrl.toString();
    a.classList.remove('hidden');
  }
}

function fmtTime(ts) {
  if (!ts) return '—';
  const d = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function openConfirm(text, onOk) {
  $('confirmText').textContent = text;
  state.confirmCallback = onOk;
  $('confirmModal').classList.remove('hidden');
}

function closeConfirm() {
  state.confirmCallback = null;
  $('confirmModal').classList.add('hidden');
}

function openFormModal(title, html, onSubmit) {
  $('formModalTitle').textContent = title;
  $('formModalErr').classList.add('hidden');
  const form = $('entityForm');
  form.innerHTML = html;
  form.onsubmit = async (e) => {
    e.preventDefault();
    $('formModalErr').classList.add('hidden');
    const submitBtn = form.querySelector('[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      await onSubmit(new FormData(form), form);
      $('formModal').classList.add('hidden');
      await refreshData();
    } catch (err) {
      let msg = err?.message || 'Could not save changes.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed.error) msg = parsed.error;
      } catch {}
      const errBox = $('formModalErr');
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  };
  $('formModal').classList.remove('hidden');
}

function exportJson() {
  const payload = {
    exportedAt: new Date().toISOString(),
    academicYears: state.data.academicYears,
    subjects: state.data.subjects,
    papers: state.data.papers,
    resources: state.data.resources,
    announcements: state.data.announcements,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nursing-notebook-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast('JSON backup downloaded.');
}

function exportPapersCsv() {
  const yearLabel = Object.fromEntries(state.data.academicYears.map((y) => [y.id, y.label]));
  const header = ['Academic Year', 'Subject Name', 'Subject Code', 'Exam Year', 'Type', 'Set', 'Status', 'Drive Link'];
  const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = state.data.papers.map((p) =>
    [yearLabel[p.yearId] || p.yearId, p.subjectName, p.subjectCode, p.examYear, p.type, p.set || '', p.status, p.driveLink]
      .map(escCsv)
      .join(',')
  );
  const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nursing-notebook-papers-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast('CSV exported.');
}

function renderOverview() {
  const d = state.data;
  const publishedPapers = d.papers.filter((p) => p.status === 'published').length;
  const draftPapers = d.papers.length - publishedPapers;
  const totalVisits = d.analyticsDaily.reduce((s, x) => s + (Number(x.visits) || 0), 0);
  const totalPaperClicks = d.analyticsDaily.reduce((s, x) => s + (Number(x.paperClicks) || 0), 0);

  const seedHtml =
    typeof PROGRAM !== 'undefined' && d.papers.length === 0
      ? `<div class="adm-seed-card">
          <div>
            <strong>Import existing archive from data.js</strong>
            <p class="sub">Safely copy all academic years, subjects, and 190 question papers into the database. Duplicates are skipped.</p>
          </div>
          <button id="seedDataBtn" class="cta" type="button">Import Archive</button>
        </div>`
      : '';

  const logsHtml = d.activityLogs.length
    ? `<div class="adm-log-list">${d.activityLogs
        .map(
          (l) => `<div class="adm-log-item">
            <div><strong>${esc(l.summary)}</strong><br><span class="sub">${esc(l.action)} · ${esc(l.entityType)}</span></div>
            <div class="adm-log-meta">${esc(fmtTime(l.createdAt))}</div>
          </div>`
        )
        .join('')}</div>`
    : '<p class="sub">No recent activity yet.</p>';

  return `${seedHtml}
    <div class="adm-kpis">
      <div class="adm-kpi"><b>${publishedPapers}</b><span>Published Papers</span></div>
      <div class="adm-kpi"><b>${draftPapers}</b><span>Draft Papers</span></div>
      <div class="adm-kpi"><b>${d.subjects.length}</b><span>Subjects</span></div>
      <div class="adm-kpi"><b>${d.academicYears.length}</b><span>Academic Years</span></div>
      <div class="adm-kpi"><b>${d.resources.length}</b><span>Resources</span></div>
      <div class="adm-kpi"><b>${d.announcements.length}</b><span>Notices</span></div>
      <div class="adm-kpi"><b>${totalVisits}</b><span>Est. Visits (30d)</span></div>
      <div class="adm-kpi"><b>${totalPaperClicks}</b><span>Paper Clicks (30d)</span></div>
    </div>
    <div class="card">
      <h2 style="margin-bottom:10px;font-size:1rem">Recent Activity</h2>
      ${logsHtml}
    </div>`;
}

function getFilteredPapers() {
  const { paperSearch, paperYear, paperStatus } = state.filters;
  const q = paperSearch.trim().toLowerCase();
  return state.data.papers
    .filter((p) => {
      if (paperYear && p.yearId !== paperYear) return false;
      if (paperStatus && p.status !== paperStatus) return false;
      if (q && !(p.subjectName.toLowerCase().includes(q) || p.subjectCode.toLowerCase().includes(q) || String(p.examYear).includes(q))) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (b.examYear - a.examYear) || a.subjectCode.localeCompare(b.subjectCode));
}

function renderPaperRowsHtml(rows) {
  const yearMap = Object.fromEntries(state.data.academicYears.map((y) => [y.id, y.label]));
  return rows.length
    ? rows
        .map(
          (p) => `<tr>
            <td><strong>${esc(p.subjectName)}</strong><br><span class="sub">${esc(p.subjectCode)}</span></td>
            <td>${esc(yearMap[p.yearId] || p.yearId)}</td>
            <td><b>${esc(p.examYear)}</b></td>
            <td>${esc(p.type)}${p.set ? ' · ' + esc(p.set) : ''}</td>
            <td><span class="adm-status ${esc(p.status)}">${esc(p.status)}</span></td>
            <td>
              <div class="adm-actions">
                <a class="adm-icon-btn" href="${esc(p.driveLink)}" target="_blank" rel="noopener noreferrer">Open</a>
                <button class="adm-icon-btn" data-edit-paper="${esc(p.id)}" type="button">Edit</button>
                <button class="adm-icon-btn del" data-del-paper="${esc(p.id)}" type="button">Delete</button>
              </div>
            </td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="6" style="text-align:center;padding:20px">No papers match your filter.</td></tr>';
}

function renderPapers() {
  const { paperSearch, paperYear, paperStatus } = state.filters;
  const rows = getFilteredPapers();

  return `<div class="adm-toolbar">
      <div class="adm-filters">
        <input id="paperSearch" class="adm-input" type="search" placeholder="Search subject, code, or year…" value="${esc(paperSearch)}">
        <select id="paperYearFilter" class="adm-select">
          <option value="">All Years</option>
          ${state.data.academicYears.map((y) => `<option value="${esc(y.id)}" ${paperYear === y.id ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
        </select>
        <select id="paperStatusFilter" class="adm-select">
          <option value="">All Status</option>
          <option value="published" ${paperStatus === 'published' ? 'selected' : ''}>Published</option>
          <option value="draft" ${paperStatus === 'draft' ? 'selected' : ''}>Draft</option>
        </select>
      </div>
      <button id="addPaperBtn" class="cta adm-sm-btn" type="button">+ Add Paper</button>
    </div>
    <p id="paperCount" class="sub">Showing ${rows.length} of ${state.data.papers.length} papers</p>
    <div class="adm-table-wrap">
      <table class="adm-table">
        <thead><tr><th>Subject</th><th>Academic Year</th><th>Exam Year</th><th>Type / Set</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody id="paperTableBody">
          ${renderPaperRowsHtml(rows)}
        </tbody>
      </table>
    </div>`;
}

function getFilteredResources() {
  const { resourceSearch, resourceCategory } = state.filters;
  const q = resourceSearch.trim().toLowerCase();
  return state.data.resources.filter((r) => {
    if (resourceCategory && r.category !== resourceCategory) return false;
    if (q && !(r.title.toLowerCase().includes(q) || (r.subjectCode || '').toLowerCase().includes(q))) return false;
    return true;
  });
}

function renderResourceRowsHtml(rows) {
  return rows.length
    ? rows
        .map(
          (r) => `<tr>
            <td><strong>${esc(r.title)}</strong><br><span class="sub">${esc((r.description || '').slice(0, 80))}</span></td>
            <td>${esc(r.category)}</td>
            <td>${esc(r.subjectCode || 'General')}</td>
            <td><span class="adm-status ${esc(r.status)}">${esc(r.status)}</span></td>
            <td>
              <div class="adm-actions">
                <a class="adm-icon-btn" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">Open</a>
                <button class="adm-icon-btn" data-edit-res="${esc(r.id)}" type="button">Edit</button>
                <button class="adm-icon-btn del" data-del-res="${esc(r.id)}" type="button">Delete</button>
              </div>
            </td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="5" style="text-align:center;padding:20px">No resources added yet.</td></tr>';
}

function renderResources() {
  const { resourceSearch, resourceCategory } = state.filters;
  const rows = getFilteredResources();

  return `<div class="adm-toolbar">
      <div class="adm-filters">
        <input id="resSearch" class="adm-input" type="search" placeholder="Search resources…" value="${esc(resourceSearch)}">
        <select id="resCatFilter" class="adm-select">
          <option value="">All Categories</option>
          ${['Book', 'PDF', 'Notes', 'Link'].map((c) => `<option value="${c}" ${resourceCategory === c ? 'selected' : ''}>${c}</option>`).join('')}
        </select>
      </div>
      <button id="addResourceBtn" class="cta adm-sm-btn" type="button">+ Add Resource</button>
    </div>
    <div class="adm-table-wrap">
      <table class="adm-table">
        <thead><tr><th>Title</th><th>Category</th><th>Subject</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody id="resourceTableBody">
          ${renderResourceRowsHtml(rows)}
        </tbody>
      </table>
    </div>`;
}

function renderSubjects() {
  const yearMap = Object.fromEntries(state.data.academicYears.map((y) => [y.id, y.label]));
  return `<div class="adm-toolbar">
      <p class="sub">${state.data.subjects.length} subjects configured</p>
      <button id="addSubjectBtn" class="cta adm-sm-btn" type="button">+ Add Subject</button>
    </div>
    <div class="adm-table-wrap">
      <table class="adm-table">
        <thead><tr><th>Code</th><th>Name</th><th>Year</th><th>Category</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${
            state.data.subjects.length
              ? state.data.subjects
                  .map(
                    (s) => `<tr>
                      <td><b>${esc(s.code)}</b></td>
                      <td>${esc(s.name)} ${s.isNew ? '<span class="pill nw">New</span>' : ''}</td>
                      <td>${esc(yearMap[s.yearId] || s.yearId)}</td>
                      <td>${esc(s.category)}</td>
                      <td><span class="adm-status ${esc(s.status)}">${esc(s.status)}</span></td>
                      <td>
                        <div class="adm-actions">
                          <button class="adm-icon-btn" data-edit-subj="${esc(s.id)}" type="button">Edit</button>
                          <button class="adm-icon-btn del" data-del-subj="${esc(s.id)}" type="button">Delete</button>
                        </div>
                      </td>
                    </tr>`
                  )
                  .join('')
              : '<tr><td colspan="6" style="text-align:center;padding:20px">No subjects found. Import from Overview or add one.</td></tr>'
          }
        </tbody>
      </table>
    </div>`;
}

function renderYears() {
  return `<div class="adm-toolbar">
      <p class="sub">${state.data.academicYears.length} academic years</p>
      <button id="addYearBtn" class="cta adm-sm-btn" type="button">+ Add Year</button>
    </div>
    <div class="adm-table-wrap">
      <table class="adm-table">
        <thead><tr><th>ID</th><th>Label</th><th>Order</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${
            state.data.academicYears.length
              ? state.data.academicYears
                  .map(
                    (y) => `<tr>
                      <td><b>${esc(y.id)}</b></td>
                      <td>${esc(y.label)}</td>
                      <td>${esc(y.order)}</td>
                      <td><span class="adm-status ${esc(y.status)}">${esc(y.status)}</span></td>
                      <td>
                        <div class="adm-actions">
                          <button class="adm-icon-btn" data-edit-year="${esc(y.id)}" type="button">Edit</button>
                          <button class="adm-icon-btn del" data-del-year="${esc(y.id)}" type="button">Delete</button>
                        </div>
                      </td>
                    </tr>`
                  )
                  .join('')
              : '<tr><td colspan="5" style="text-align:center;padding:20px">No academic years yet.</td></tr>'
          }
        </tbody>
      </table>
    </div>`;
}

function renderAnnouncements() {
  return `<div class="adm-toolbar">
      <p class="sub">${state.data.announcements.length} notices</p>
      <button id="addNoticeBtn" class="cta adm-sm-btn" type="button">+ Post Notice</button>
    </div>
    <div class="adm-table-wrap">
      <table class="adm-table">
        <thead><tr><th>Title</th><th>Type</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${
            state.data.announcements.length
              ? state.data.announcements
                  .map(
                    (n) => `<tr>
                      <td><strong>${esc(n.title)}</strong><br><span class="sub">${esc((n.body || '').slice(0, 90))}</span></td>
                      <td>${esc(n.type)}</td>
                      <td><span class="adm-status ${esc(n.status)}">${esc(n.status)}</span></td>
                      <td>
                        <div class="adm-actions">
                          <button class="adm-icon-btn" data-edit-notice="${esc(n.id)}" type="button">Edit</button>
                          <button class="adm-icon-btn del" data-del-notice="${esc(n.id)}" type="button">Delete</button>
                        </div>
                      </td>
                    </tr>`
                  )
                  .join('')
              : '<tr><td colspan="4" style="text-align:center;padding:20px">No announcements yet.</td></tr>'
          }
        </tbody>
      </table>
    </div>`;
}

function renderAnalytics() {
  const daily = state.data.analyticsDaily;
  const subjects = state.data.analyticsSubjects;
  const maxClicks = Math.max(1, ...subjects.map((s) => Number(s.clicks) || 0));

  return `<div class="card">
      <h2 style="margin-bottom:10px;font-size:1rem">Popular Subjects (by paper clicks)</h2>
      ${
        subjects.length
          ? `<div style="display:grid;gap:8px">${subjects
              .map(
                (s) => `<div class="adm-bar-row">
                  <span><strong>${esc(s.subjectCode)}</strong></span>
                  <div class="adm-bar-bg"><div class="adm-bar-fill" style="width:${Math.round(((Number(s.clicks) || 0) / maxClicks) * 100)}%"></div></div>
                  <span style="text-align:right"><b>${esc(s.clicks)}</b></span>
                </div>`
              )
              .join('')}</div>`
          : '<p class="sub">No paper clicks recorded yet. Clicks are tracked automatically on the live site.</p>'
      }
    </div>
    <div class="adm-table-wrap">
      <table class="adm-table">
        <thead><tr><th>Date (UTC)</th><th>Est. Visits</th><th>Paper Clicks</th><th>Resource Clicks</th></tr></thead>
        <tbody>
          ${
            daily.length
              ? daily
                  .map(
                    (d) => `<tr>
                      <td><b>${esc(d.date)}</b></td>
                      <td>${esc(d.visits ?? 0)}</td>
                      <td>${esc(d.paperClicks ?? 0)}</td>
                      <td>${esc(d.resourceClicks ?? 0)}</td>
                    </tr>`
                  )
                  .join('')
              : '<tr><td colspan="4" style="text-align:center;padding:20px">No daily traffic data yet.</td></tr>'
          }
        </tbody>
      </table>
    </div>`;
}

function openPaperForm(existing = null) {
  const subjOpts = state.data.subjects
    .map(
      (s) =>
        `<option value="${esc(s.code)}" data-name="${esc(s.name)}" data-year="${esc(s.yearId)}" ${existing?.subjectCode === s.code ? 'selected' : ''}>${esc(s.code)} — ${esc(s.name)}</option>`
    )
    .join('');

  openFormModal(
    existing ? 'Edit Question Paper' : 'Add Question Paper',
    `<div class="adm-field">
        <label>Subject</label>
        ${
          subjOpts
            ? `<select name="subjectCode" class="adm-select" required>${subjOpts}</select>`
            : `<input name="subjectCode" class="adm-input" placeholder="e.g. B124" required value="${esc(existing?.subjectCode || '')}">`
        }
      </div>
      <div class="adm-field-row">
        <div class="adm-field">
          <label>Exam Year</label>
          <input name="examYear" type="number" class="adm-input" min="2000" max="2100" required value="${esc(existing?.examYear || new Date().getFullYear())}">
        </div>
        <div class="adm-field">
          <label>Type</label>
          <select name="type" class="adm-select">
            <option value="Written" ${existing?.type === 'Written' ? 'selected' : ''}>Written</option>
            <option value="MCQ" ${existing?.type === 'MCQ' ? 'selected' : ''}>MCQ</option>
          </select>
        </div>
      </div>
      <div class="adm-field-row">
        <div class="adm-field">
          <label>Set (optional)</label>
          <input name="set" class="adm-input" maxlength="40" placeholder="e.g. Set A" value="${esc(existing?.set || '')}">
        </div>
        <div class="adm-field">
          <label>Status</label>
          <select name="status" class="adm-select">
            <option value="published" ${existing?.status !== 'draft' ? 'selected' : ''}>Published</option>
            <option value="draft" ${existing?.status === 'draft' ? 'selected' : ''}>Draft</option>
          </select>
        </div>
      </div>
      <div class="adm-field">
        <label>Google Drive Share Link</label>
        <input name="driveLink" type="url" class="adm-input" required placeholder="https://drive.google.com/file/d/..." value="${esc(existing?.driveLink || '')}">
      </div>
      <div class="adm-modal-btns">
        <button class="b-out" type="button" onclick="document.getElementById('formModal').classList.add('hidden')">Cancel</button>
        <button class="cta adm-sm-btn" type="submit">${existing ? 'Save Changes' : 'Add Paper'}</button>
      </div>`,
    async (fd, form) => {
      const code = fd.get('subjectCode');
      const sel = form.querySelector('select[name="subjectCode"]')?.selectedOptions?.[0];
      await savePaper(
        {
          subjectCode: code,
          subjectName: sel?.dataset.name || existing?.subjectName || code,
          yearId: sel?.dataset.year || existing?.yearId || 'year-1',
          examYear: fd.get('examYear'),
          type: fd.get('type'),
          set: fd.get('set'),
          driveLink: fd.get('driveLink'),
          status: fd.get('status'),
        },
        state.data.papers,
        existing?.id || ''
      );
      showToast(existing ? 'Paper updated.' : 'Paper added.');
    }
  );
}

function openResourceForm(existing = null) {
  openFormModal(
    existing ? 'Edit Resource' : 'Add Resource',
    `<div class="adm-field"><label>Title</label><input name="title" class="adm-input" maxlength="140" required value="${esc(existing?.title || '')}"></div>
      <div class="adm-field-row">
        <div class="adm-field"><label>Category</label>
          <select name="category" class="adm-select">${['Book', 'PDF', 'Notes', 'Link'].map((c) => `<option value="${c}" ${existing?.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
        </div>
        <div class="adm-field"><label>Status</label>
          <select name="status" class="adm-select">
            <option value="published" ${existing?.status !== 'draft' ? 'selected' : ''}>Published</option>
            <option value="draft" ${existing?.status === 'draft' ? 'selected' : ''}>Draft</option>
          </select>
        </div>
      </div>
      <div class="adm-field-row">
        <div class="adm-field"><label>Subject Code (optional)</label><input name="subjectCode" class="adm-input" maxlength="20" placeholder="e.g. B124" value="${esc(existing?.subjectCode || '')}"></div>
        <div class="adm-field"><label>Academic Year</label>
          <select name="yearId" class="adm-select">
            <option value="">All Years</option>
            ${state.data.academicYears.map((y) => `<option value="${esc(y.id)}" ${existing?.yearId === y.id ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="adm-field"><label>URL</label><input name="url" type="url" class="adm-input" required placeholder="https://..." value="${esc(existing?.url || '')}"></div>
      <div class="adm-field"><label>Description</label><textarea name="description" class="adm-textarea" maxlength="500">${esc(existing?.description || '')}</textarea></div>
      <div class="adm-modal-btns">
        <button class="b-out" type="button" onclick="document.getElementById('formModal').classList.add('hidden')">Cancel</button>
        <button class="cta adm-sm-btn" type="submit">${existing ? 'Save Changes' : 'Add Resource'}</button>
      </div>`,
    async (fd) => {
      await saveResource(Object.fromEntries(fd.entries()), existing?.id || '');
      showToast(existing ? 'Resource updated.' : 'Resource added.');
    }
  );
}

function openSubjectForm(existing = null) {
  openFormModal(
    existing ? 'Edit Subject' : 'Add Subject',
    `<div class="adm-field-row">
        <div class="adm-field"><label>Subject Code</label><input name="code" class="adm-input" required maxlength="20" placeholder="B124" ${existing ? 'readonly' : ''} value="${esc(existing?.code || '')}"></div>
        <div class="adm-field"><label>Academic Year</label>
          <select name="yearId" class="adm-select" required>
            ${state.data.academicYears.map((y) => `<option value="${esc(y.id)}" ${existing?.yearId === y.id ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="adm-field"><label>Subject Name</label><input name="name" class="adm-input" required maxlength="120" value="${esc(existing?.name || '')}"></div>
      <div class="adm-field-row">
        <div class="adm-field"><label>Category</label>
          <select name="category" class="adm-select">${['General', 'Foundational', 'Professional'].map((c) => `<option value="${c}" ${existing?.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
        </div>
        <div class="adm-field"><label>Sort Order</label><input name="order" type="number" class="adm-input" min="0" max="100" value="${esc(existing?.order ?? state.data.subjects.length)}"></div>
      </div>
      <div class="adm-field-row">
        <div class="adm-field"><label>Status</label>
          <select name="status" class="adm-select">
            <option value="published" ${existing?.status !== 'draft' ? 'selected' : ''}>Published</option>
            <option value="draft" ${existing?.status === 'draft' ? 'selected' : ''}>Draft</option>
          </select>
        </div>
        <div class="adm-field" style="align-content:end">
          <label class="adm-check"><input name="isNew" type="checkbox" ${existing?.isNew ? 'checked' : ''}> New subject (no past papers)</label>
        </div>
      </div>
      <div class="adm-modal-btns">
        <button class="b-out" type="button" onclick="document.getElementById('formModal').classList.add('hidden')">Cancel</button>
        <button class="cta adm-sm-btn" type="submit">${existing ? 'Save Changes' : 'Add Subject'}</button>
      </div>`,
    async (fd) => {
      await saveSubject(
        {
          code: fd.get('code'),
          name: fd.get('name'),
          yearId: fd.get('yearId'),
          category: fd.get('category'),
          order: fd.get('order'),
          status: fd.get('status'),
          isNew: fd.get('isNew') === 'on',
        },
        !existing,
        existing?.id || ''
      );
      showToast(existing ? 'Subject updated.' : 'Subject added.');
    }
  );
}

function openYearForm(existing = null) {
  openFormModal(
    existing ? 'Edit Academic Year' : 'Add Academic Year',
    `<div class="adm-field"><label>ID (slug)</label><input name="id" class="adm-input" required placeholder="year-1" ${existing ? 'readonly' : ''} value="${esc(existing?.id || '')}"></div>
      <div class="adm-field"><label>Label</label><input name="label" class="adm-input" required maxlength="40" placeholder="1st Year" value="${esc(existing?.label || '')}"></div>
      <div class="adm-field-row">
        <div class="adm-field"><label>Order</label><input name="order" type="number" class="adm-input" min="0" max="20" value="${esc(existing?.order ?? state.data.academicYears.length)}"></div>
        <div class="adm-field"><label>Status</label>
          <select name="status" class="adm-select">
            <option value="published" ${existing?.status !== 'draft' ? 'selected' : ''}>Published</option>
            <option value="draft" ${existing?.status === 'draft' ? 'selected' : ''}>Draft</option>
          </select>
        </div>
      </div>
      <div class="adm-modal-btns">
        <button class="b-out" type="button" onclick="document.getElementById('formModal').classList.add('hidden')">Cancel</button>
        <button class="cta adm-sm-btn" type="submit">${existing ? 'Save Changes' : 'Add Year'}</button>
      </div>`,
    async (fd) => {
      await saveAcademicYear(existing?.id || fd.get('id'), Object.fromEntries(fd.entries()), !existing);
      showToast(existing ? 'Academic year updated.' : 'Academic year added.');
    }
  );
}

function openNoticeForm(existing = null) {
  openFormModal(
    existing ? 'Edit Announcement' : 'Post Announcement',
    `<div class="adm-field"><label>Title</label><input name="title" class="adm-input" required maxlength="140" value="${esc(existing?.title || '')}"></div>
      <div class="adm-field"><label>Message</label><textarea name="body" class="adm-textarea" required maxlength="1000">${esc(existing?.body || '')}</textarea></div>
      <div class="adm-field-row">
        <div class="adm-field"><label>Type</label>
          <select name="type" class="adm-select">${['info', 'warning', 'important'].map((t) => `<option value="${t}" ${existing?.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
        </div>
        <div class="adm-field"><label>Status</label>
          <select name="status" class="adm-select">
            <option value="published" ${existing?.status !== 'draft' ? 'selected' : ''}>Published</option>
            <option value="draft" ${existing?.status === 'draft' ? 'selected' : ''}>Draft</option>
          </select>
        </div>
      </div>
      <div class="adm-field"><label>Optional Link URL</label><input name="linkUrl" type="url" class="adm-input" placeholder="https://..." value="${esc(existing?.linkUrl || '')}"></div>
      <div class="adm-modal-btns">
        <button class="b-out" type="button" onclick="document.getElementById('formModal').classList.add('hidden')">Cancel</button>
        <button class="cta adm-sm-btn" type="submit">${existing ? 'Save Changes' : 'Post Notice'}</button>
      </div>`,
    async (fd) => {
      await saveAnnouncement(Object.fromEntries(fd.entries()), existing?.id || '');
      showToast(existing ? 'Notice updated.' : 'Notice posted.');
    }
  );
}

function bindTabEvents() {
  const root = $('tabContent');
  root.querySelector('#seedDataBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Importing…';
    try {
      const count = await seedFromStaticProgram(PROGRAM, state.data.papers, (done, total) => {
        btn.textContent = `Importing ${done}/${total}…`;
      });
      showToast(`Imported ${count} records.`);
      await refreshData();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Import Archive';
      showToast('Import failed: ' + err.message);
    }
  });

  const bindPaperRowActions = () => {
    root.querySelectorAll('[data-edit-paper]').forEach((b) =>
      b.addEventListener('click', () => openPaperForm(state.data.papers.find((p) => p.id === b.dataset.editPaper)))
    );
    root.querySelectorAll('[data-del-paper]').forEach((b) =>
      b.addEventListener('click', () => {
        const p = state.data.papers.find((x) => x.id === b.dataset.delPaper);
        openConfirm(`Delete ${p.subjectCode} (${p.examYear}) ${p.type}?`, async () => {
          await deletePaper(p.id, `${p.subjectCode} ${p.examYear} ${p.type}`);
          showToast('Paper deleted.');
          await refreshData();
        });
      })
    );
  };
  const updatePaperRows = () => {
    const tbody = root.querySelector('#paperTableBody');
    const countEl = root.querySelector('#paperCount');
    if (!tbody) return;
    const rows = getFilteredPapers();
    tbody.innerHTML = renderPaperRowsHtml(rows);
    if (countEl) countEl.textContent = `Showing ${rows.length} of ${state.data.papers.length} papers`;
    bindPaperRowActions();
  };

  root.querySelector('#paperSearch')?.addEventListener('input', (e) => {
    state.filters.paperSearch = e.target.value;
    updatePaperRows();
  });
  root.querySelector('#paperYearFilter')?.addEventListener('change', (e) => {
    state.filters.paperYear = e.target.value;
    updatePaperRows();
  });
  root.querySelector('#paperStatusFilter')?.addEventListener('change', (e) => {
    state.filters.paperStatus = e.target.value;
    updatePaperRows();
  });
  root.querySelector('#addPaperBtn')?.addEventListener('click', () => openPaperForm(null));
  bindPaperRowActions();

  const bindResourceRowActions = () => {
    root.querySelectorAll('[data-edit-res]').forEach((b) =>
      b.addEventListener('click', () => openResourceForm(state.data.resources.find((r) => r.id === b.dataset.editRes)))
    );
    root.querySelectorAll('[data-del-res]').forEach((b) =>
      b.addEventListener('click', () => {
        const r = state.data.resources.find((x) => x.id === b.dataset.delRes);
        openConfirm(`Delete resource "${r.title}"?`, async () => {
          await deleteResource(r.id, r.title);
          showToast('Resource deleted.');
          await refreshData();
        });
      })
    );
  };
  const updateResourceRows = () => {
    const tbody = root.querySelector('#resourceTableBody');
    if (!tbody) return;
    tbody.innerHTML = renderResourceRowsHtml(getFilteredResources());
    bindResourceRowActions();
  };

  root.querySelector('#resSearch')?.addEventListener('input', (e) => {
    state.filters.resourceSearch = e.target.value;
    updateResourceRows();
  });
  root.querySelector('#resCatFilter')?.addEventListener('change', (e) => {
    state.filters.resourceCategory = e.target.value;
    updateResourceRows();
  });
  root.querySelector('#addResourceBtn')?.addEventListener('click', () => openResourceForm(null));
  bindResourceRowActions();

  root.querySelector('#addSubjectBtn')?.addEventListener('click', () => openSubjectForm(null));
  root.querySelectorAll('[data-edit-subj]').forEach((b) =>
    b.addEventListener('click', () => openSubjectForm(state.data.subjects.find((s) => s.id === b.dataset.editSubj)))
  );
  root.querySelectorAll('[data-del-subj]').forEach((b) =>
    b.addEventListener('click', () => {
      const s = state.data.subjects.find((x) => x.id === b.dataset.delSubj);
      const childPapers = state.data.papers.filter((p) => p.subjectCode === s.code).length;
      if (childPapers > 0) {
        showToast(`Cannot delete ${s.code}: ${childPapers} paper(s) exist under this subject.`);
        return;
      }
      openConfirm(`Delete subject ${s.code} — ${s.name}?`, async () => {
        await deleteSubject(s.id, s.code);
        showToast('Subject deleted.');
        await refreshData();
      });
    })
  );

  root.querySelector('#addYearBtn')?.addEventListener('click', () => openYearForm(null));
  root.querySelectorAll('[data-edit-year]').forEach((b) =>
    b.addEventListener('click', () => openYearForm(state.data.academicYears.find((y) => y.id === b.dataset.editYear)))
  );
  root.querySelectorAll('[data-del-year]').forEach((b) =>
    b.addEventListener('click', () => {
      const y = state.data.academicYears.find((x) => x.id === b.dataset.delYear);
      const childSubjects = state.data.subjects.filter((s) => s.yearId === y.id).length;
      const childPapers = state.data.papers.filter((p) => p.yearId === y.id).length;
      if (childSubjects > 0 || childPapers > 0) {
        showToast(`Cannot delete ${y.label}: ${childSubjects} subject(s) and ${childPapers} paper(s) exist.`);
        return;
      }
      openConfirm(`Delete academic year "${y.label}"?`, async () => {
        await deleteAcademicYear(y.id, y.label);
        showToast('Academic year deleted.');
        await refreshData();
      });
    })
  );

  root.querySelector('#addNoticeBtn')?.addEventListener('click', () => openNoticeForm(null));
  root.querySelectorAll('[data-edit-notice]').forEach((b) =>
    b.addEventListener('click', () => openNoticeForm(state.data.announcements.find((n) => n.id === b.dataset.editNotice)))
  );
  root.querySelectorAll('[data-del-notice]').forEach((b) =>
    b.addEventListener('click', () => {
      const n = state.data.announcements.find((x) => x.id === b.dataset.delNotice);
      openConfirm(`Delete announcement "${n.title}"?`, async () => {
        await deleteAnnouncement(n.id, n.title);
        showToast('Announcement deleted.');
        await refreshData();
      });
    })
  );
}

let studentCache = { loaded: false, rows: [], loading: false };

async function loadStudentsForTab() {
  if (studentCache.loading) return;
  studentCache.loading = true;
  try {
    const rows = await listAllStudentProgress();
    rows.sort((a, b) => {
      const ta = a.lastSeenAt?.toMillis ? a.lastSeenAt.toMillis() : new Date(a.lastSeenAt || 0).getTime();
      const tb = b.lastSeenAt?.toMillis ? b.lastSeenAt.toMillis() : new Date(b.lastSeenAt || 0).getTime();
      return tb - ta;
    });
    studentCache = { loaded: true, rows, loading: false };
  } catch (err) {
    studentCache = { loaded: true, rows: [], loading: false };
    console.warn('Could not load student progress:', err?.message || err);
  }
  if (state.tab === 'students') renderTab();
}

function renderStudents() {
  if (!studentCache.loaded) {
    loadStudentsForTab();
    return '<div class="card"><p class="sub">Loading student progress…</p></div>';
  }
  const rows = studentCache.rows || [];
  const totalStudents = rows.length;
  const totalCompleted = rows.reduce((s, r) => s + (Array.isArray(r.completedBoards) ? r.completedBoards.length : 0), 0);
  const totalOpens = rows.reduce((s, r) => s + Number(r.totalOpens || 0), 0);

  const tableRows = rows.length
    ? rows
        .map((r) => {
          const read = Array.isArray(r.boardsRead) ? r.boardsRead : [];
          const done = Array.isArray(r.completedBoards) ? r.completedBoards : [];
          const badges = (arr, cls) =>
            arr.length ? arr.map((c) => `<span class="adm-status ${cls}" style="margin:2px">${esc(c)}</span>`).join('') : '<span class="sub">—</span>';
          return `<tr>
            <td><strong>${esc(r.displayName || 'Student')}</strong><br><span class="sub">${esc(r.email || '')}</span></td>
            <td>${badges(read, 'draft')}</td>
            <td>${badges(done, 'published')}</td>
            <td><b>${esc(r.totalOpens || 0)}</b></td>
            <td>${esc(fmtTime(r.lastSeenAt))}</td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="5" style="text-align:center;padding:20px">No students have signed in yet.</td></tr>';

  return `<div class="adm-kpis">
      <div class="adm-kpi"><b>${totalStudents}</b><span>Signed-in Students</span></div>
      <div class="adm-kpi"><b>${totalCompleted}</b><span>Boards Completed</span></div>
      <div class="adm-kpi"><b>${totalOpens}</b><span>Total Board Opens</span></div>
    </div>
    <div class="card" style="overflow-x:auto">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <h2 style="margin:0;font-size:1rem">Student Board Progress</h2>
        <button id="reloadStudentsBtn" class="b-out adm-sm-btn" type="button" onclick="window.__reloadStudents && window.__reloadStudents()">Refresh</button>
      </div>
      <table class="adm-table">
        <thead><tr><th>Student</th><th>Opened Boards</th><th>Completed Boards</th><th>Opens</th><th>Last Active</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>`;
}

window.__reloadStudents = () => {
  studentCache.loaded = false;
  renderTab();
};

function renderTab() {
  document.querySelectorAll('.adm-tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === state.tab));
  const map = {
    overview: renderOverview,
    papers: renderPapers,
    resources: renderResources,
    subjects: renderSubjects,
    years: renderYears,
    announcements: renderAnnouncements,
    students: renderStudents,
    analytics: renderAnalytics,
  };
  $('tabContent').innerHTML = (map[state.tab] || renderOverview)();
  bindTabEvents();
}

async function refreshData() {
  state.data = await adminFetchAll();
  renderTab();
}

async function boot() {
  fb = await getFirebase();

  $('googleSignInBtn').onclick = async () => {
    $('authMessage').classList.add('hidden');
    try {
      await signInWithPopup(fb.auth, fb.googleProvider);
    } catch (err) {
      const code = err?.code || '';
      const needsBrowser = [
        'auth/popup-blocked',
        'auth/popup-closed-by-user',
        'auth/cancelled-popup-request',
        'auth/unauthorized-domain',
      ].includes(code);
      showAuthError(err?.message || 'Sign-in failed. Please try again.', needsBrowser || window.self !== window.top);
    }
  };

  $('logoutBtn').onclick = () => signOut(fb.auth);
  $('switchAccountBtn').onclick = () => signOut(fb.auth);
  $('refreshBtn').onclick = async () => {
    await refreshData();
    showToast('Dashboard refreshed.');
  };
  $('exportJsonBtn').onclick = exportJson;
  $('exportCsvBtn').onclick = exportPapersCsv;
  $('closeFormModal').onclick = () => $('formModal').classList.add('hidden');
  $('cancelConfirmBtn').onclick = closeConfirm;
  $('okConfirmBtn').onclick = async () => {
    const fn = state.confirmCallback;
    closeConfirm();
    if (fn) {
      try {
        await fn();
      } catch (err) {
        showToast('Delete failed: ' + err.message);
      }
    }
  };

  document.querySelectorAll('.adm-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      renderTab();
    });
  });

  if (window.self !== window.top) {
    const a = $('openInBrowserLink');
    a.href = standaloneUrl.toString();
    a.classList.remove('hidden');
  }

  onAuthStateChanged(fb.auth, async (user) => {
    if (!user) {
      $('authGate').classList.remove('hidden');
      $('adminApp').classList.add('hidden');
      $('adminLoading').classList.add('hidden');
      $('logoutBtn').classList.add('hidden');
      $('switchAccountBtn').classList.add('hidden');
      return;
    }

    if (!isAuthorizedAdmin(user)) {
      $('authGate').classList.remove('hidden');
      $('adminApp').classList.add('hidden');
      $('adminLoading').classList.add('hidden');
      $('logoutBtn').classList.remove('hidden');
      $('switchAccountBtn').classList.remove('hidden');
      showAuthError(`Access denied for ${user.email || 'this account'}. Only ${AUTHORIZED_ADMIN_EMAIL} is authorized.`);
      return;
    }

    $('authGate').classList.add('hidden');
    $('adminLoading').classList.remove('hidden');
    $('logoutBtn').classList.remove('hidden');
    $('switchAccountBtn').classList.add('hidden');
    $('adminEmailLabel').textContent = user.email;

    try {
      await refreshData();
      $('adminLoading').classList.add('hidden');
      $('adminApp').classList.remove('hidden');
    } catch (err) {
      $('adminLoading').classList.add('hidden');
      $('authGate').classList.remove('hidden');
      showAuthError('Failed to load dashboard data. Please check permissions and retry.');
      console.error(err);
    }
  });
}

boot().catch((err) => {
  showAuthError('Could not initialize authentication: ' + err.message);
});
