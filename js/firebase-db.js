/* Nursing Notebook Firestore data operations, validation, duplicate detection, and structured error handling */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
import { getFirebase } from './firebase-config.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function handleFirestoreError(error, operationType, path, auth) {
  const u = auth?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId || null,
      providerInfo: (u?.providerData || []).map((p) => ({
        providerId: p.providerId,
        email: p.email,
      })),
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  const e = new Error(JSON.stringify(errInfo));
  e.firestoreErrorInfo = errInfo;
  throw e;
}

/* Validation helpers aligned with firebase-blueprint.json & firestore.rules */
export function isValidDriveLink(url) {
  return typeof url === 'string' && url.length <= 1000 && /^https:\/\/drive\.google\.com\//.test(url.trim());
}

export function isValidHttpUrl(url) {
  return typeof url === 'string' && url.length <= 1000 && /^https?:\/\//.test(url.trim());
}

export function sanitizeSlug(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/* Public read-only loaders (no login required; always filtered by status == 'published') */
export async function loadPublishedCatalog() {
  const { db, auth } = await getFirebase();
  try {
    const [yearsSnap, subjectsSnap, papersSnap, noticesSnap, resourcesSnap] = await Promise.all([
      getDocs(query(collection(db, 'academic_years'), where('status', '==', 'published'))),
      getDocs(query(collection(db, 'subjects'), where('status', '==', 'published'))),
      getDocs(query(collection(db, 'papers'), where('status', '==', 'published'))),
      getDocs(query(collection(db, 'announcements'), where('status', '==', 'published'))),
      getDocs(query(collection(db, 'resources'), where('status', '==', 'published'))),
    ]);
    return {
      academicYears: yearsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      subjects: subjectsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      papers: papersSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      announcements: noticesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      resources: resourcesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'public_catalog', auth);
  }
}

/* Admin activity logger */
export async function logActivity(action, entityType, entityId, summary) {
  const { db, auth } = await getFirebase();
  const user = auth.currentUser;
  if (!user) return;
  try {
    await addDoc(collection(db, 'activity_logs'), {
      action: String(action).slice(0, 60),
      entityType: String(entityType).slice(0, 40),
      entityId: String(entityId).slice(0, 100),
      summary: String(summary).slice(0, 300),
      actorUid: user.uid,
      actorEmail: user.email || '',
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'activity_logs', auth);
  }
}

/* Admin full reads */
export async function adminFetchAll() {
  const { db, auth } = await getFirebase();
  try {
    const [years, subjects, papers, resources, announcements, logs, daily, subjStats] = await Promise.all([
      getDocs(collection(db, 'academic_years')),
      getDocs(collection(db, 'subjects')),
      getDocs(collection(db, 'papers')),
      getDocs(collection(db, 'resources')),
      getDocs(collection(db, 'announcements')),
      getDocs(query(collection(db, 'activity_logs'), orderBy('createdAt', 'desc'), limit(25))),
      getDocs(query(collection(db, 'analytics_daily'), orderBy('date', 'desc'), limit(30))),
      getDocs(query(collection(db, 'analytics_subjects'), orderBy('clicks', 'desc'), limit(15))),
    ]);
    return {
      academicYears: years.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      subjects: subjects.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      papers: papers.docs.map((d) => ({ id: d.id, ...d.data() })),
      resources: resources.docs.map((d) => ({ id: d.id, ...d.data() })),
      announcements: announcements.docs.map((d) => ({ id: d.id, ...d.data() })),
      activityLogs: logs.docs.map((d) => ({ id: d.id, ...d.data() })),
      analyticsDaily: daily.docs.map((d) => ({ id: d.id, ...d.data() })),
      analyticsSubjects: subjStats.docs.map((d) => ({ id: d.id, ...d.data() })),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'admin_dashboard', auth);
  }
}

/* CRUD: Academic Years */
export async function saveAcademicYear(id, payload, isNew = false) {
  const { db, auth } = await getFirebase();
  const uid = auth.currentUser?.uid;
  const docId = sanitizeSlug(id || payload.label);
  if (!docId) throw new Error('Academic Year ID is required');
  const order = Number(payload.order ?? 0);
  if (!Number.isInteger(order) || order < 0 || order > 20) throw new Error('Order must be a whole number between 0 and 20.');
  const data = {
    label: String(payload.label || '').trim().slice(0, 40),
    order,
    status: payload.status === 'draft' ? 'draft' : 'published',
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
  try {
    await setDoc(doc(db, 'academic_years', docId), data);
    await logActivity(isNew ? 'create_year' : 'update_year', 'academic_years', docId, `${isNew ? 'Added' : 'Updated'} ${data.label}`);
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `academic_years/${docId}`, auth);
  }
}

export async function deleteAcademicYear(id, label) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'academic_years', id));
    await logActivity('delete_year', 'academic_years', id, `Deleted year ${label || id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `academic_years/${id}`, auth);
  }
}

/* CRUD: Subjects */
export async function saveSubject(payload, isNew = false, existingId = '') {
  const { db, auth } = await getFirebase();
  const uid = auth.currentUser?.uid;
  const code = String(payload.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,20}$/.test(code)) throw new Error('Subject code must be 2–20 uppercase letters, digits, or hyphens.');
  const docId = existingId || code;
  const order = Number(payload.order ?? 0);
  if (!Number.isInteger(order) || order < 0 || order > 100) throw new Error('Order must be a whole number between 0 and 100.');
  const data = {
    name: String(payload.name || '').trim().slice(0, 120),
    code,
    yearId: String(payload.yearId || '').trim().slice(0, 40),
    category: ['General', 'Foundational', 'Professional'].includes(payload.category) ? payload.category : 'Professional',
    isNew: Boolean(payload.isNew),
    order,
    status: payload.status === 'draft' ? 'draft' : 'published',
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
  if (!data.name || !data.yearId) throw new Error('Subject name and academic year are required.');
  try {
    await setDoc(doc(db, 'subjects', docId), data);
    await logActivity(isNew ? 'create_subject' : 'update_subject', 'subjects', docId, `${isNew ? 'Added' : 'Updated'} ${code} — ${data.name}`);
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `subjects/${docId}`, auth);
  }
}

export async function deleteSubject(id, label) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'subjects', id));
    await logActivity('delete_subject', 'subjects', id, `Deleted subject ${label || id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `subjects/${id}`, auth);
  }
}

/* Duplicate detection key for papers */
export function paperDuplicateKey(p) {
  return [
    String(p.subjectCode || '').trim().toUpperCase(),
    String(p.examYear || '').trim(),
    String(p.type || '').trim(),
    String(p.set || '').trim().toLowerCase(),
  ].join('__');
}

/* CRUD: Papers */
export async function savePaper(payload, existingPapers = [], existingId = '') {
  const { db, auth } = await getFirebase();
  const uid = auth.currentUser?.uid;
  const subjectCode = String(payload.subjectCode || '').trim().toUpperCase();
  const examYear = Number(payload.examYear);
  const type = payload.type === 'MCQ' ? 'MCQ' : 'Written';
  const set = String(payload.set || '').trim().slice(0, 40);
  const driveLink = String(payload.driveLink || '').trim();

  if (!/^[A-Z0-9-]{2,20}$/.test(subjectCode)) throw new Error('Valid subject code is required.');
  if (!Number.isInteger(examYear) || examYear < 2000 || examYear > 2100) throw new Error('Exam year must be between 2000 and 2100.');
  if (!isValidDriveLink(driveLink)) throw new Error('Drive link must start with https://drive.google.com/');

  const key = paperDuplicateKey({ subjectCode, examYear, type, set });
  const duplicate = existingPapers.find((p) => p.id !== existingId && paperDuplicateKey(p) === key);
  if (duplicate) {
    throw new Error(`Duplicate paper detected: ${subjectCode} (${examYear}) ${type}${set ? ' ' + set : ''} already exists.`);
  }

  const baseData = {
    subjectCode,
    subjectName: String(payload.subjectName || subjectCode).trim().slice(0, 120),
    yearId: String(payload.yearId || '').trim().slice(0, 40),
    examYear,
    type,
    set,
    driveLink,
    status: payload.status === 'draft' ? 'draft' : 'published',
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };

  try {
    if (existingId) {
      await updateDoc(doc(db, 'papers', existingId), baseData);
      await logActivity('update_paper', 'papers', existingId, `Updated ${subjectCode} ${examYear} ${type}${set ? ' ' + set : ''}`);
      return existingId;
    }
    const created = await addDoc(collection(db, 'papers'), {
      ...baseData,
      createdAt: serverTimestamp(),
    });
    await logActivity('create_paper', 'papers', created.id, `Added ${subjectCode} ${examYear} ${type}${set ? ' ' + set : ''}`);
    return created.id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, existingId ? `papers/${existingId}` : 'papers', auth);
  }
}

export async function deletePaper(id, summary) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'papers', id));
    await logActivity('delete_paper', 'papers', id, `Deleted paper ${summary || id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `papers/${id}`, auth);
  }
}

/* CRUD: Resources */
export async function saveResource(payload, existingId = '') {
  const { db, auth } = await getFirebase();
  const uid = auth.currentUser?.uid;
  const title = String(payload.title || '').trim().slice(0, 140);
  const url = String(payload.url || '').trim();
  if (!title) throw new Error('Resource title is required.');
  if (!isValidHttpUrl(url)) throw new Error('URL must start with http:// or https://');

  const baseData = {
    title,
    category: ['Book', 'PDF', 'Notes', 'Link'].includes(payload.category) ? payload.category : 'Link',
    subjectCode: String(payload.subjectCode || '').trim().toUpperCase().slice(0, 20),
    yearId: String(payload.yearId || '').trim().slice(0, 40),
    url,
    description: String(payload.description || '').trim().slice(0, 500),
    status: payload.status === 'draft' ? 'draft' : 'published',
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };

  try {
    if (existingId) {
      await updateDoc(doc(db, 'resources', existingId), baseData);
      await logActivity('update_resource', 'resources', existingId, `Updated resource: ${title}`);
      return existingId;
    }
    const created = await addDoc(collection(db, 'resources'), {
      ...baseData,
      createdAt: serverTimestamp(),
    });
    await logActivity('create_resource', 'resources', created.id, `Added resource: ${title}`);
    return created.id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, existingId ? `resources/${existingId}` : 'resources', auth);
  }
}

export async function deleteResource(id, title) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'resources', id));
    await logActivity('delete_resource', 'resources', id, `Deleted resource: ${title || id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `resources/${id}`, auth);
  }
}

/* CRUD: Announcements */
export async function saveAnnouncement(payload, existingId = '') {
  const { db, auth } = await getFirebase();
  const uid = auth.currentUser?.uid;
  const title = String(payload.title || '').trim().slice(0, 140);
  const body = String(payload.body || '').trim().slice(0, 1000);
  const linkUrl = String(payload.linkUrl || '').trim();
  if (!title || !body) throw new Error('Notice title and message are required.');
  if (linkUrl && !isValidHttpUrl(linkUrl)) throw new Error('Optional link must start with http:// or https://');

  const baseData = {
    title,
    body,
    type: ['info', 'warning', 'important'].includes(payload.type) ? payload.type : 'info',
    linkUrl,
    status: payload.status === 'draft' ? 'draft' : 'published',
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };

  try {
    if (existingId) {
      await updateDoc(doc(db, 'announcements', existingId), baseData);
      await logActivity('update_announcement', 'announcements', existingId, `Updated notice: ${title}`);
      return existingId;
    }
    const created = await addDoc(collection(db, 'announcements'), {
      ...baseData,
      createdAt: serverTimestamp(),
    });
    await logActivity('create_announcement', 'announcements', created.id, `Posted notice: ${title}`);
    return created.id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, existingId ? `announcements/${existingId}` : 'announcements', auth);
  }
}

export async function deleteAnnouncement(id, title) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'announcements', id));
    await logActivity('delete_announcement', 'announcements', id, `Deleted notice: ${title || id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `announcements/${id}`, auth);
  }
}

/* One-click seed from existing data.js PROGRAM array (skips duplicates safely) */
export async function seedFromStaticProgram(program, existingPapers = [], onProgress) {
  const { db, auth } = await getFirebase();
  const uid = auth.currentUser?.uid;
  const catMap = { '1': 'General', '2': 'Foundational', '3': 'Professional' };
  const existingKeys = new Set(existingPapers.map(paperDuplicateKey));

  const ops = [];
  program.forEach((yr, yi) => {
    const yearId = `year-${yi + 1}`;
    ops.push({
      ref: doc(db, 'academic_years', yearId),
      data: {
        label: yr.label,
        order: yi,
        status: 'published',
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      },
    });
    (yr.subjects || []).forEach((s, si) => {
      ops.push({
        ref: doc(db, 'subjects', s.code),
        data: {
          name: s.name,
          code: s.code,
          yearId,
          category: catMap[s.code[2]] || 'Professional',
          isNew: Boolean(s.new),
          order: si,
          status: 'published',
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        },
      });
      Object.entries(s.papers || {}).forEach(([examYear, list]) => {
        (list || []).forEach((p) => {
          const item = {
            subjectCode: s.code,
            subjectName: s.name,
            yearId,
            examYear: Number(examYear),
            type: p.t === 'MCQ' ? 'MCQ' : 'Written',
            set: p.s || '',
            driveLink: p.l,
            status: 'published',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            updatedBy: uid,
          };
          const key = paperDuplicateKey(item);
          if (existingKeys.has(key)) return;
          existingKeys.add(key);
          ops.push({
            ref: doc(collection(db, 'papers')),
            data: item,
          });
        });
      });
    });
  });

  const CHUNK = 400;
  let done = 0;
  try {
    for (let i = 0; i < ops.length; i += CHUNK) {
      const batch = writeBatch(db);
      ops.slice(i, i + CHUNK).forEach((op) => batch.set(op.ref, op.data));
      await batch.commit();
      done += Math.min(CHUNK, ops.length - i);
      if (typeof onProgress === 'function') onProgress(done, ops.length);
    }
    await logActivity('seed_data', 'system', 'data.js', `Imported ${ops.length} records from data.js`);
    return ops.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'seed_batch', auth);
  }
}

/* Student progress helpers (per-student Gmail login + board tracking) */
export async function loadStudentProgress(uid) {
  if (!uid) return null;
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'student_progress', uid));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `student_progress/${uid}`, auth);
  }
}

export async function upsertStudentProgress(user, patch = {}) {
  if (!user || !user.uid || !user.email) return null;
  const { db, auth } = await getFirebase();
  const ref = doc(db, 'student_progress', user.uid);
  try {
    const existingSnap = await getDoc(ref);
    const existing = existingSnap.exists() ? existingSnap.data() : null;

    const cleanList = (arr) =>
      Array.from(
        new Set(
          (Array.isArray(arr) ? arr : [])
            .map((x) => String(x || '').trim().toUpperCase())
            .filter((x) => x.length >= 2 && x.length <= 20)
        )
      ).slice(0, 100);

    const boardsRead = cleanList(patch.boardsRead !== undefined ? patch.boardsRead : existing?.boardsRead);
    const completedBoards = cleanList(patch.completedBoards !== undefined ? patch.completedBoards : existing?.completedBoards);
    const totalOpensRaw = patch.totalOpens !== undefined ? Number(patch.totalOpens) : Number(existing?.totalOpens || 0);
    const totalOpens = Math.max(0, Math.min(100000, Math.floor(Number.isFinite(totalOpensRaw) ? totalOpensRaw : 0)));
    const lastBoard = String(patch.lastBoard !== undefined ? patch.lastBoard : existing?.lastBoard || '')
      .trim()
      .toUpperCase()
      .slice(0, 40);
    const displayName = String(user.displayName || existing?.displayName || '').trim().slice(0, 120);
    const rawPhoto = String(user.photoURL || existing?.photoURL || '').trim().slice(0, 1000);
    const photoURL = rawPhoto.startsWith('https://') ? rawPhoto : '';

    const payload = {
      uid: user.uid,
      email: user.email,
      displayName,
      photoURL,
      boardsRead,
      completedBoards,
      totalOpens,
      lastBoard,
      lastSeenAt: serverTimestamp(),
      createdAt: existing?.createdAt || serverTimestamp(),
    };

    await setDoc(ref, payload);
    return {
      ...payload,
      boardsRead,
      completedBoards,
      totalOpens,
      lastBoard,
      lastSeenAt: new Date(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `student_progress/${user.uid}`, auth);
  }
}

export async function listAllStudentProgress() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'student_progress'));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'student_progress', auth);
  }
}
