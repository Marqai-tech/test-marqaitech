// Zustand store for the Onboarding 2.0 module (mock, client-side only).

import { create } from 'zustand';
import {
  EMPLOYEES,
  SEED_HIRES,
  resolveOwnerRole,
  templateById,
  type DocumentItem,
  type DocStatus,
  type NewHire,
  type OwnerRole,
  type PolicyItem,
  type SessionItem,
  type SessionType,
  type TaskItem,
  type TaskStatus,
  type TrainingItem,
} from './mockData';

export type View = 'dashboard' | 'home' | 'wizard' | 'tracking' | 'employee';
export type ModuleKey = 'documents' | 'policies' | 'orientation' | 'induction' | 'trainings' | 'tasks';

let seq = 1000;
function uid(prefix: string) {
  seq += 1;
  return `${prefix}-${seq}`;
}

export interface ModuleProgress {
  key: ModuleKey;
  label: string;
  done: number;
  total: number;
}

export function moduleProgress(h: NewHire): ModuleProgress[] {
  const induction = h.sessions.filter((s) => s.type === 'induction');
  const orientation = h.sessions.filter((s) => s.type === 'orientation');
  return [
    { key: 'documents', label: 'Documents', done: h.documents.filter((d) => d.status === 'verified').length, total: h.documents.length },
    { key: 'policies', label: 'Policies', done: h.policies.filter((p) => p.status === 'acknowledged').length, total: h.policies.length },
    { key: 'orientation', label: 'Orientation', done: orientation.filter((s) => s.status === 'completed').length, total: orientation.length },
    { key: 'induction', label: 'Induction', done: induction.filter((s) => s.status === 'completed').length, total: induction.length },
    { key: 'trainings', label: 'Trainings', done: h.trainings.filter((t) => t.status === 'completed').length, total: h.trainings.length },
    { key: 'tasks', label: 'Tasks', done: h.tasks.filter((t) => t.status === 'done').length, total: h.tasks.length },
  ];
}

export function overallProgress(h: NewHire): number {
  const mods = moduleProgress(h).filter((m) => m.total > 0);
  if (mods.length === 0) return 0;
  const pct = (mods.reduce((acc, m) => acc + m.done / m.total, 0) / mods.length) * 100;
  return Math.round(pct);
}

export interface NextAction {
  headline: string;
  cta: string;
  view: Exclude<View, 'employee'>;
  done: boolean;
}

const NEXT_BY_MODULE: Record<ModuleKey, string> = {
  documents: 'Collect & verify pending documents',
  policies: 'Chase pending policy acknowledgements',
  orientation: 'Complete orientation sessions',
  induction: 'Complete induction sessions',
  trainings: 'Drive pending trainings to completion',
  tasks: 'Close out pending tasks',
};

/** The single most important thing HR should do next for this hire. */
export function nextAction(h: NewHire): NextAction {
  if (h.status === 'draft') {
    return { headline: 'Finish setup & launch', cta: 'Continue setup', view: 'wizard', done: false };
  }
  if (h.status === 'completed') {
    return { headline: 'Onboarding complete', cta: 'View summary', view: 'tracking', done: true };
  }
  const first = moduleProgress(h).find((m) => m.total > 0 && m.done < m.total);
  if (first) {
    return { headline: NEXT_BY_MODULE[first.key], cta: 'Track progress', view: 'tracking', done: false };
  }
  return { headline: 'All modules complete', cta: 'View summary', view: 'tracking', done: true };
}

function refreshStatus(h: NewHire): NewHire {
  if (h.status !== 'launched') return h;
  const allDone = moduleProgress(h).every((m) => m.total === 0 || m.done === m.total);
  return allDone ? { ...h, status: 'completed' } : h;
}

interface OnboardingState {
  view: View;
  activeHireId: string | null;
  wizardStep: number;
  draft: NewHire | null;
  hires: NewHire[];

  setView: (v: View) => void;
  openTracking: (id: string) => void;
  openEmployee: (id: string) => void;
  startWizard: () => void;
  setWizardStep: (n: number) => void;
  updateDraft: (patch: Partial<NewHire>) => void;
  applyTemplateToDraft: (templateId: string) => void;
  addDraftDocument: (name: string) => void;
  removeDraftDocument: (id: string) => void;
  toggleDraftDocRequired: (id: string) => void;
  addDraftPolicy: (name: string, category: string) => void;
  removeDraftPolicy: (id: string) => void;
  addDraftSession: (s: { title: string; type: SessionType; day: string; time: string; ownerRole: OwnerRole }) => void;
  removeDraftSession: (id: string) => void;
  addDraftTraining: (name: string, duration: string, mode: 'Self-paced' | 'Live session') => void;
  removeDraftTraining: (id: string) => void;
  addDraftTask: (title: string, ownerId: string, due: string) => void;
  setDraftTaskOwner: (taskId: string, ownerId: string) => void;
  removeDraftTask: (id: string) => void;
  launchDraft: () => void;

  submitDocument: (hireId: string, docId: string) => void;
  verifyDocument: (hireId: string, docId: string) => void;
  acknowledgePolicy: (hireId: string, policyId: string) => void;
  completeSession: (hireId: string, sessionId: string) => void;
  advanceTraining: (hireId: string, trainingId: string) => void;
  completeTraining: (hireId: string, trainingId: string) => void;
  setTaskStatus: (hireId: string, taskId: string, status: TaskStatus) => void;
  resetDemo: () => void;
}

export const useOnboarding = create<OnboardingState>()((set, get) => {
  const patchHire = (hireId: string, fn: (h: NewHire) => NewHire) => {
    set((s) => ({ hires: s.hires.map((h) => (h.id === hireId ? refreshStatus(fn(h)) : h)) }));
  };

  return {
    view: 'dashboard',
    activeHireId: null,
    wizardStep: 0,
    draft: null,
    hires: SEED_HIRES,

    setView: (v) => set({ view: v }),
    openTracking: (id) => set({ view: 'tracking', activeHireId: id }),
    openEmployee: (id) => set({ view: 'employee', activeHireId: id }),

    startWizard: () => {
      const existing = get().draft;
      if (existing) {
        set({ view: 'wizard' });
        return;
      }
      const fresh: NewHire = {
        id: 'draft',
        name: '',
        email: '',
        position: '',
        department: '',
        startDate: '',
        workMode: 'Office',
        employmentType: 'Full-time',
        templateId: null,
        managerId: null,
        buddyId: null,
        documents: [],
        policies: [],
        sessions: [],
        trainings: [],
        tasks: [],
        status: 'draft',
      };
      set({ draft: fresh, wizardStep: 0, view: 'wizard', activeHireId: null });
    },

    setWizardStep: (n) => set({ wizardStep: n }),

    updateDraft: (patch) => {
      const d = get().draft;
      if (!d) return;
      let tasks = d.tasks;
      // When manager or buddy is picked, auto-fill owners on tasks that were
      // left empty because they belonged to the Manager / Buddy role.
      if (patch.managerId !== undefined || patch.buddyId !== undefined) {
        const managerId = patch.managerId !== undefined ? patch.managerId : d.managerId;
        const buddyId = patch.buddyId !== undefined ? patch.buddyId : d.buddyId;
        tasks = tasks.map((t) =>
          t.ownerId === '' && t.ownerRole ? { ...t, ownerId: resolveOwnerRole(t.ownerRole, managerId, buddyId) } : t,
        );
      }
      set({ draft: { ...d, ...patch, tasks } });
    },

    applyTemplateToDraft: (templateId) => {
      const t = templateById(templateId);
      const d = get().draft;
      if (!t || !d) return;
      const documents: DocumentItem[] = t.documents.map((x) => ({ id: uid('doc'), name: x.name, required: x.required, status: 'pending' }));
      const policies: PolicyItem[] = t.policies.map((x) => ({ id: uid('pol'), name: x.name, category: x.category, status: 'sent' }));
      const sessions: SessionItem[] = t.sessions.map((x) => ({ id: uid('ses'), title: x.title, type: x.type, day: x.day, time: x.time, ownerRole: x.ownerRole, status: 'scheduled' }));
      const trainings: TrainingItem[] = t.trainings.map((x) => ({ id: uid('trn'), name: x.name, duration: x.duration, mode: x.mode, progress: 0, status: 'not-started' }));
      const tasks: TaskItem[] = t.tasks.map((x) => ({ id: uid('tsk'), title: x.title, ownerRole: x.ownerRole, ownerId: resolveOwnerRole(x.ownerRole, d.managerId, d.buddyId), due: x.due, status: 'todo' }));
      set({ draft: { ...d, templateId: t.id, documents, policies, sessions, trainings, tasks } });
    },

    addDraftDocument: (name) => {
      const d = get().draft;
      if (!d || !name.trim()) return;
      set({ draft: { ...d, documents: [...d.documents, { id: uid('doc'), name: name.trim(), required: true, status: 'pending' }] } });
    },
    removeDraftDocument: (id) => {
      const d = get().draft;
      if (!d) return;
      set({ draft: { ...d, documents: d.documents.filter((x) => x.id !== id) } });
    },
    toggleDraftDocRequired: (id) => {
      const d = get().draft;
      if (!d) return;
      set({ draft: { ...d, documents: d.documents.map((x) => (x.id === id ? { ...x, required: !x.required } : x)) } });
    },

    addDraftPolicy: (name, category) => {
      const d = get().draft;
      if (!d || !name.trim()) return;
      set({ draft: { ...d, policies: [...d.policies, { id: uid('pol'), name: name.trim(), category: category.trim() || 'General', status: 'sent' }] } });
    },
    removeDraftPolicy: (id) => {
      const d = get().draft;
      if (!d) return;
      set({ draft: { ...d, policies: d.policies.filter((x) => x.id !== id) } });
    },

    addDraftSession: (s) => {
      const d = get().draft;
      if (!d || !s.title.trim()) return;
      set({ draft: { ...d, sessions: [...d.sessions, { id: uid('ses'), title: s.title.trim(), type: s.type, day: s.day || 'Day 1', time: s.time || '10:00 AM', ownerRole: s.ownerRole, status: 'scheduled' }] } });
    },
    removeDraftSession: (id) => {
      const d = get().draft;
      if (!d) return;
      set({ draft: { ...d, sessions: d.sessions.filter((x) => x.id !== id) } });
    },

    addDraftTraining: (name, duration, mode) => {
      const d = get().draft;
      if (!d || !name.trim()) return;
      set({ draft: { ...d, trainings: [...d.trainings, { id: uid('trn'), name: name.trim(), duration: duration || '45 min', mode, progress: 0, status: 'not-started' }] } });
    },
    removeDraftTraining: (id) => {
      const d = get().draft;
      if (!d) return;
      set({ draft: { ...d, trainings: d.trainings.filter((x) => x.id !== id) } });
    },

    addDraftTask: (title, ownerId, due) => {
      const d = get().draft;
      if (!d || !title.trim()) return;
      const emp = EMPLOYEES.find((e) => e.id === ownerId);
      set({ draft: { ...d, tasks: [...d.tasks, { id: uid('tsk'), title: title.trim(), ownerRole: emp ? emp.role : undefined, ownerId, due: due || 'Day 1', status: 'todo' }] } });
    },
    setDraftTaskOwner: (taskId, ownerId) => {
      const d = get().draft;
      if (!d) return;
      const emp = EMPLOYEES.find((e) => e.id === ownerId);
      set({ draft: { ...d, tasks: d.tasks.map((t) => (t.id === taskId ? { ...t, ownerId, ownerRole: emp ? emp.role : t.ownerRole } : t)) } });
    },
    removeDraftTask: (id) => {
      const d = get().draft;
      if (!d) return;
      set({ draft: { ...d, tasks: d.tasks.filter((x) => x.id !== id) } });
    },

    launchDraft: () => {
      const d = get().draft;
      if (!d) return;
      const id = uid('hire');
      const hire: NewHire = { ...d, id, status: 'launched', launchedAt: 'Just now' };
      set({ hires: [hire, ...get().hires], draft: null, wizardStep: 0, view: 'tracking', activeHireId: id });
    },

    submitDocument: (hireId, docId) =>
      patchHire(hireId, (h) => ({
        ...h,
        documents: h.documents.map((d) => (d.id === docId && d.status === 'pending' ? { ...d, status: 'submitted' satisfies DocStatus } : d)),
      })),
    verifyDocument: (hireId, docId) =>
      patchHire(hireId, (h) => ({
        ...h,
        documents: h.documents.map((d) => (d.id === docId && d.status === 'submitted' ? { ...d, status: 'verified' satisfies DocStatus } : d)),
      })),
    acknowledgePolicy: (hireId, policyId) =>
      patchHire(hireId, (h) => ({
        ...h,
        policies: h.policies.map((p) => (p.id === policyId && p.status === 'sent' ? { ...p, status: 'acknowledged', acknowledgedAt: 'Just now' } : p)),
      })),
    completeSession: (hireId, sessionId) =>
      patchHire(hireId, (h) => ({
        ...h,
        sessions: h.sessions.map((s) => (s.id === sessionId && s.status === 'scheduled' ? { ...s, status: 'completed' } : s)),
      })),
    advanceTraining: (hireId, trainingId) =>
      patchHire(hireId, (h) => ({
        ...h,
        trainings: h.trainings.map((t) => {
          if (t.id !== trainingId || t.status === 'completed') return t;
          if (t.status === 'not-started') return { ...t, status: 'in-progress', progress: 25 };
          const p = Math.min(100, t.progress + 25);
          return { ...t, progress: p, status: p >= 100 ? 'completed' : 'in-progress' };
        }),
      })),
    completeTraining: (hireId, trainingId) =>
      patchHire(hireId, (h) => ({
        ...h,
        trainings: h.trainings.map((t) => (t.id === trainingId ? { ...t, progress: 100, status: 'completed' } : t)),
      })),
    setTaskStatus: (hireId, taskId, status) =>
      patchHire(hireId, (h) => ({
        ...h,
        tasks: h.tasks.map((t) => (t.id === taskId ? { ...t, status } : t)),
      })),

    resetDemo: () =>
      set({
        hires: SEED_HIRES.map((h) => ({ ...h })),
        draft: null,
        wizardStep: 0,
        view: 'dashboard',
        activeHireId: null,
      }),
  };
});
