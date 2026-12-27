/* Optional Student Gmail Sign-In & Board Progress Tracker for Nursing Notebook */
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import { getFirebase } from './firebase-config.js';
import { loadStudentProgress, upsertStudentProgress } from './firebase-db.js';

let currentUser = null;
let currentProgress = null;
let authRef = null;
let providerRef = null;
let saveTimer = null;

function esc(t) {
  return String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function getAllSubjects() {
  const list = [];
  const prog = typeof window.PROGRAM !== 'undefined' && Array.isArray(window.PROGRAM) ? window.PROGRAM : [];
  prog.forEach((y) => {
    (y.subjects || []).forEach((s) => {
      if (s && s.code) {
        list.push({
          code: String(s.code).trim().toUpperCase(),
          name: s.name || s.code,
          year: y.label || '',
        });
      }
    });
  });
  return list;
}

function getCurrentBoardFromHash() {
  const h = (location.hash || '').replace(/^#/, '');
  // Matches #subject/B124 or #questions/B124 or #s/b124
  const m = h.match(/(?:subject|questions|s|board)\/([a-zA-Z0-9-]{2,20})/i);
  if (m) return m[1].toUpperCase();
  const q = h.match(/code=([a-zA-Z0-9-]{2,20})/i);
  if (q) return q[1].toUpperCase();
  return '';
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('on'), 2600);
}

function scheduleSync(patch) {
  if (!currentUser) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const updated = await upsertStudentProgress(currentUser, patch);
      if (updated) {
        currentProgress = updated;
        renderAuthButton();
        renderProgressModalIfOpen();
      }
    } catch (err) {
      console.warn('Student progress sync skipped:', err?.message || err);
    }
  }, 400);
}

function recordBoardRead(code) {
  const upper = String(code || '').trim().toUpperCase();
  if (!upper || upper.length < 2 || upper.length > 20 || !currentUser || !currentProgress) return;
  const boardsRead = Array.isArray(currentProgress.boardsRead) ? [...currentProgress.boardsRead] : [];
  if (!boardsRead.includes(upper)) boardsRead.push(upper);
  const totalOpens = Number(currentProgress.totalOpens || 0) + 1;
  currentProgress = {
    ...currentProgress,
    boardsRead,
    totalOpens,
    lastBoard: upper,
  };
  scheduleSync({
    boardsRead,
    completedBoards: currentProgress.completedBoards || [],
    totalOpens,
    lastBoard: upper,
  });
}

function toggleBoardCompleted(code) {
  const upper = String(code || '').trim().toUpperCase();
  if (!upper || !currentUser || !currentProgress) return;
  const read = Array.isArray(currentProgress.boardsRead) ? [...currentProgress.boardsRead] : [];
  const done = Array.isArray(currentProgress.completedBoards) ? [...currentProgress.completedBoards] : [];
  const idx = done.indexOf(upper);
  if (idx >= 0) {
    done.splice(idx, 1);
    showToast(`${upper} unmarked`);
  } else {
    done.push(upper);
    if (!read.includes(upper)) read.push(upper);
    showToast(`${upper} marked as Completed!`);
  }
  currentProgress = { ...currentProgress, boardsRead: read, completedBoards: done, lastBoard: upper };
  renderAuthButton();
  renderProgressModalIfOpen();
  scheduleSync({
    boardsRead: read,
    completedBoards: done,
    totalOpens: Number(currentProgress.totalOpens || 0),
    lastBoard: upper,
  });
}

function ensureAuthButton() {
  const topIn = document.querySelector('header.top .top-in');
  if (!topIn) return null;
  let btn = document.getElementById('studentAuthBtn');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'studentAuthBtn';
    btn.type = 'button';
    btn.className = 'stu-auth-btn';
    btn.addEventListener('click', onAuthBtnClick);
    topIn.appendChild(btn);
  }
  return btn;
}

function renderAuthButton() {
  const btn = ensureAuthButton();
  if (!btn) return;
  if (!currentUser) {
    btn.classList.remove('signed-in');
    btn.innerHTML = 'Sign In';
    btn.title = 'Sign in with Gmail to track your board progress';
    return;
  }
  const doneCount = (currentProgress?.completedBoards || []).length;
  const readCount = (currentProgress?.boardsRead || []).length;
  const name = (currentUser.displayName || currentUser.email || 'Student').split(' ')[0];
  btn.classList.add('signed-in');
  btn.innerHTML = `<span class="stu-dot" aria-hidden="true"></span><span>${esc(name)}</span><span class="stu-count">${doneCount}/${readCount}</span>`;
  btn.title = `Signed in as ${currentUser.email} — Click to view progress`;
}

async function onAuthBtnClick() {
  if (!currentUser) {
    try {
      const fb = await getFirebase();
      authRef = fb.auth;
      providerRef = fb.googleProvider;
      await signInWithPopup(authRef, providerRef);
      showToast('Signed in! Progress tracking enabled.');
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user') return;
      if (code === 'auth/unauthorized-domain') {
        showToast('Domain not authorized in Firebase Console.');
      } else {
        showToast('Sign-in failed. Please try again.');
      }
      console.error('Student sign-in error:', err);
    }
    return;
  }
  openProgressModal();
}

function ensureProgressModal() {
  let ov = document.getElementById('stuModalOv');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'stuModalOv';
    ov.className = 'stu-modal-ov hidden';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'Student Progress');
    ov.addEventListener('click', (e) => {
      if (e.target === ov) closeProgressModal();
    });
    document.body.appendChild(ov);
  }
  return ov;
}

function openProgressModal() {
  const ov = ensureProgressModal();
  ov.classList.remove('hidden');
  renderProgressModalIfOpen();
}

function closeProgressModal() {
  const ov = document.getElementById('stuModalOv');
  if (ov) ov.classList.add('hidden');
}

function renderProgressModalIfOpen() {
  const ov = document.getElementById('stuModalOv');
  if (!ov || ov.classList.contains('hidden') || !currentUser) return;

  const subjects = getAllSubjects();
  const readSet = new Set(currentProgress?.boardsRead || []);
  const doneSet = new Set(currentProgress?.completedBoards || []);
  const total = subjects.length || 14;
  const pct = total ? Math.round((doneSet.size / total) * 100) : 0;

  const listHtml = subjects
    .map((s) => {
      const isDone = doneSet.has(s.code);
      const isRead = readSet.has(s.code);
      return `<div class="stu-sub-row ${isDone ? 'done' : isRead ? 'read' : ''}">
        <div class="stu-sub-info">
          <strong>${esc(s.name)}</strong>
          <small>${esc(s.code)}${s.year ? ' · ' + esc(s.year) : ''}${isDone ? ' · Completed' : isRead ? ' · Opened' : ''}</small>
        </div>
        <button type="button" class="stu-chk-btn ${isDone ? 'on' : ''}" data-toggle-board="${esc(s.code)}">${isDone ? 'Done ✓' : 'Mark Done'}</button>
      </div>`;
    })
    .join('');

  ov.innerHTML = `<div class="stu-modal">
    <div class="stu-modal-head">
      <div>
        <h2>My Study Progress</h2>
        <p class="stu-email">${esc(currentUser.email)}</p>
      </div>
      <button type="button" class="stu-x" id="stuCloseBtn" aria-label="Close">&times;</button>
    </div>
    <div class="stu-stats">
      <div><b>${readSet.size}</b><span>Opened</span></div>
      <div><b>${doneSet.size}</b><span>Completed</span></div>
      <div><b>${pct}%</b><span>Progress</span></div>
    </div>
    <div class="stu-bar"><div class="stu-bar-fill" style="width:${pct}%"></div></div>
    <div class="stu-sub-list">${listHtml || '<p class="sub">No boards loaded yet.</p>'}</div>
    <div class="stu-modal-foot">
      <button type="button" class="b-out stu-signout-btn" id="stuSignOutBtn">Sign Out</button>
      <button type="button" class="b-dark" id="stuDoneBtn">Close</button>
    </div>
  </div>`;

  ov.querySelector('#stuCloseBtn')?.addEventListener('click', closeProgressModal);
  ov.querySelector('#stuDoneBtn')?.addEventListener('click', closeProgressModal);
  ov.querySelector('#stuSignOutBtn')?.addEventListener('click', async () => {
    try {
      if (authRef) await signOut(authRef);
      closeProgressModal();
      showToast('Signed out.');
    } catch (err) {
      console.error('Sign out error:', err);
    }
  });
  ov.querySelectorAll('[data-toggle-board]').forEach((b) => {
    b.addEventListener('click', () => toggleBoardCompleted(b.getAttribute('data-toggle-board')));
  });
}

async function init() {
  ensureAuthButton();
  renderAuthButton();

  try {
    const fb = await getFirebase();
    authRef = fb.auth;
    providerRef = fb.googleProvider;

    onAuthStateChanged(authRef, async (user) => {
      currentUser = user || null;
      if (!currentUser) {
        currentProgress = null;
        renderAuthButton();
        return;
      }
      try {
        let prog = await loadStudentProgress(currentUser.uid);
        if (!prog) {
          prog = await upsertStudentProgress(currentUser, {
            boardsRead: [],
            completedBoards: [],
            totalOpens: 0,
            lastBoard: '',
          });
        } else {
          prog = await upsertStudentProgress(currentUser, {});
        }
        currentProgress = prog;
      } catch (err) {
        console.warn('Could not load student progress:', err?.message || err);
        currentProgress = { boardsRead: [], completedBoards: [], totalOpens: 0, lastBoard: '' };
      }
      renderAuthButton();
      const board = getCurrentBoardFromHash();
      if (board) recordBoardRead(board);
    });
  } catch (err) {
    console.warn('Student auth init skipped:', err?.message || err);
  }

  // Track board visits via hash navigation
  window.addEventListener('hashchange', () => {
    const board = getCurrentBoardFromHash();
    if (board) recordBoardRead(board);
  });

  // Track clicks on subject/b124.html links
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    const m = href.match(/subject\/([a-zA-Z0-9-]+)\.html/i);
    if (m) recordBoardRead(m[1].toUpperCase());
  });
}

window.NNBStudent = {
  getCurrentUser: () => currentUser,
  getProgress: () => currentProgress,
  recordBoardRead,
  toggleBoardCompleted,
  openProgressModal,
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
