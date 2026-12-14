import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Goal, Task, KPI, SyncStatus, Client, GoalTemplate, Confidence, User, Team } from '../types';
import { createInitialGoals, createInitialTasks, createInitialKPIs } from '../constants/seedData';
import { createInitialUsers } from '../constants/users';
import { createInitialTeams } from '../constants/teams';
import { goalStatus } from '../utils/colors';
import { krProgress } from '../utils/progress';
import { migrateClientChannelScopes, migrateKRIds } from './migration';
import { pruneHistory } from '../utils/history';
import { bridgePost, bridgePut, bridgePutEntity, bridgeDelete, bridgeWriteFailed, bridgeCheckIn, newOperationId, writeError } from './bridgeSync';
import type { WriteResult } from './bridgeSync';
import { hasFeature, getRuntimeMode } from '../editions/entitlements';

/** Recalculate goal progress and status from its KRs */
function recalcGoal(goal: Goal): Goal {
  if (goal.keyResults.length === 0) return goal;
  const progress = goal.keyResults.reduce((sum, k) => sum + k.progress, 0) / goal.keyResults.length;
  return { ...goal, progress, status: goalStatus(progress) };
}

function isMonitorActive(until?: string): boolean {
  return !!until && new Date(until) > new Date();
}

/** Other store actions may clone untouched goals while a save is in flight. */
function sameSnapshot(a: Goal, b: Goal | undefined): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Same content regardless of version: an earlier write's version bump is not a newer edit. */
function sameContent(a: Goal, b: Goal | undefined): boolean {
  return !!b && sameSnapshot({ ...a, version: undefined }, { ...b, version: undefined });
}

/**
 * Goals arriving from the bridge carry raw facts; progress semantics are
 * client-owned (krProgress is the single source of truth), so recompute every
 * KR and the goal rollup on the way in.
 */
function withRecomputedProgress(goal: Goal): Goal {
  const keyResults = goal.keyResults.map((kr) => {
    const progress = krProgress(kr.start, kr.target, kr.current);
    return { ...kr, progress, status: goalStatus(progress) };
  });
  return recalcGoal({ ...goal, keyResults });
}

interface AppStore {
  goals: Goal[];
  tasks: Task[];
  kpis: KPI[];

  // Goals
  /** Success means the bridge accepted the write; failures remain retryable in the form. */
  addGoal: (goal: Goal) => Promise<WriteResult>;
  setGoals: (goals: Goal[]) => void;
  checkInKR: (goalId: string, krId: string, entry: { value: number; confidence?: Confidence; note?: string; actor: string }) => void;
  setMonitor: (type: 'goal' | 'client', id: string, days: number | null) => void;
  updateGoal: (id: string, updates: Partial<Omit<Goal, 'id'>>) => Promise<WriteResult>;
  /** Archive (or restore) every goal of one period — R6-5. Returns the ids touched. */
  setPeriodArchived: (period: string, archived: boolean) => string[];
  deleteGoal: (id: string) => void;

  // Live KR sync
  syncLiveKRBatch: (results: Array<{ goalId: string; krId: string; current?: number; error?: string; status: SyncStatus }>) => void;

  setKPIs: (kpis: KPI[]) => void;

  // Tasks
  addTask: (task: Task) => void;
  setTasks: (tasks: Task[]) => void;
  moveTask: (id: string, status: Task['status']) => void;
  toggleSubtask: (taskId: string, subtaskIndex: number) => void;
  addBulkTasks: (tasks: Task[]) => void;
  updateTask: (id: string, updates: Partial<Omit<Task, 'id'>>) => void;
  deleteTask: (id: string) => void;

  // Clients
  clients: Client[];
  addClient: (client: Client) => void;
  updateClient: (id: string, updates: Partial<Omit<Client, 'id'>>) => void;
  deleteClient: (id: string, cascade: boolean) => void;

  // Users & Teams
  users: User[];
  teams: Team[];
  addUser: (user: User) => void;
  updateUser: (id: number, updates: Partial<Omit<User, 'id'>>) => void;
  deleteUser: (id: number, reassignTo: number | null) => void;
  addTeam: (team: Team) => void;
  updateTeam: (id: string, updates: Partial<Omit<Team, 'id'>>) => void;
  deleteTeam: (id: string) => void;

  // Goal Templates
  goalTemplates: GoalTemplate[];
  addGoalTemplate: (template: GoalTemplate) => void;
  updateGoalTemplate: (id: string, updates: Partial<Omit<GoalTemplate, 'id'>>) => void;
  deleteGoalTemplate: (id: string, cascade: boolean) => void;
  materializeTemplate: (templateId: string, clientIds: string[], ownerIndex?: number) => void;
  syncTemplateToGoals: (templateId: string) => void;

  // Bridge sync
  _initFromBridge: (state: { goals: Goal[]; tasks: Task[]; clients: Client[]; goalTemplates: GoalTemplate[]; users: User[]; teams: Team[]; kpis: KPI[] }) => void;
  _mergeChanges: (changes: { goals?: Goal[]; tasks?: Task[]; clients?: Client[]; goalTemplates?: GoalTemplate[]; users?: User[]; teams?: Team[]; kpis?: KPI[]; deletions?: { goals?: string[]; tasks?: string[]; clients?: string[]; users?: string[]; teams?: string[]; goalTemplates?: string[]; kpis?: string[] } }) => void;
}

export const useStore = create<AppStore>()(
  persist(
    (set, get) => {
      /** Version-checked, per-entity-serialized PUT; conflicts refresh from the
       *  server row and notify App (bridge-write-conflict → toast). */
      const putVersioned = (kind: 'goals' | 'tasks', id: string) => {
        const find = () => (kind === 'goals'
          ? get().goals.find((g) => g.id === id)
          : get().tasks.find((t) => t.id === id));
        const full = find();
        if (!full) return Promise.resolve<WriteResult>({ ok: false, error: 'Item no longer exists' });
        return bridgePutEntity(kind, full as unknown as Record<string, unknown> & { id: string }, {
          getVersion: () => find()?.version,
          onVersion: (version) => set((s) => (kind === 'goals'
            ? { goals: s.goals.map((g) => (g.id === id ? { ...g, version } : g)) }
            : { tasks: s.tasks.map((t) => (t.id === id ? { ...t, version } : t)) })),
          onConflict: (current) => {
            get()._mergeChanges(kind === 'goals'
              ? { goals: [current as Goal] }
              : { tasks: [current as Task] });
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('bridge-write-conflict'));
            }
          },
        });
      };

      return {
      goals: createInitialGoals(),
      tasks: createInitialTasks(),
      kpis: createInitialKPIs(),
      clients: [],
      users: createInitialUsers(),
      teams: createInitialTeams(),
      goalTemplates: [],

      addGoal: async (goal) => {
        set((s) => ({ goals: [goal, ...s.goals] }));
        try {
          await bridgePost('/api/goals', goal);
          return { ok: true };
        } catch (err) {
          set((s) => ({ goals: s.goals.filter((g) => g.id !== goal.id || !sameSnapshot(g, goal)) }));
          bridgeWriteFailed(err);
          return writeError(err);
        }
      },
      setGoals: (goals) => set({ goals }),

      checkInKR: (goalId, krId, entry) => {
        set((s) => {
          const goals = structuredClone(s.goals);
          const goalIdx = goals.findIndex((g) => g.id === goalId);
          if (goalIdx === -1) return {};
          const kr = goals[goalIdx].keyResults.find((k) => k.id === krId);
          if (!kr) return {};

          if (!kr.history) kr.history = [];
          kr.history.push({
            timestamp: new Date().toISOString(),
            value: entry.value,
            confidence: entry.confidence,
            note: entry.note,
            actor: entry.actor,
            source: 'check-in',
          });

          if (!kr.liveConfig) {
            kr.current = entry.value;
            kr.progress = krProgress(kr.start, kr.target, kr.current);
            kr.status = goalStatus(kr.progress);
          }

          kr.history = pruneHistory(kr.history);
          goals[goalIdx] = recalcGoal(goals[goalIdx]);

          return { goals };
        });
        const updated = get().goals.find((g) => g.id === goalId);
        if (!updated?.keyResults.some((k) => k.id === krId)) return;
        // One command (ADR-B3, F4): the bridge owns the measured value and the
        // history row and answers with the authoritative goal, which replaces
        // the optimistic copy above (progress is recomputed on merge). No
        // structural PUT follows — a member may not make one, and the value
        // must not depend on it. The operation id makes a retry replay-safe.
        bridgeCheckIn(goalId, {
          krId, value: entry.value, confidence: entry.confidence, note: entry.note, actor: entry.actor,
          operationId: newOperationId(),
        }, {
          onGoal: (goal) => get()._mergeChanges({ goals: [goal as Goal] }),
        });
      },

      setMonitor: (type, id, days) => {
        set((s) => {
          const monitorUntil = days === null
            ? undefined
            : new Date(Date.now() + days * 86400000).toISOString();

          if (type === 'goal') {
            return {
              goals: s.goals.map((g) =>
                g.id === id ? { ...g, monitorUntil } : g,
              ),
            };
          }
          return {
            clients: s.clients.map((c) =>
              c.id === id ? { ...c, monitorUntil } : c,
            ),
          };
        });
        if (type === 'goal') {
          putVersioned('goals', id);
        } else {
          const full = get().clients.find((c) => c.id === id);
          if (full) bridgePut(`/api/clients/${id}`, full).catch(bridgeWriteFailed);
        }
      },

      syncLiveKRBatch: (results) =>
        set((s) => {
          const goals = structuredClone(s.goals);
          const goalIndexMap = new Map(goals.map((g, i) => [g.id, i]));
          const touchedGoals = new Set<number>();

          for (const r of results) {
            const goalIdx = goalIndexMap.get(r.goalId) ?? -1;
            if (goalIdx === -1) continue;
            const goal = goals[goalIdx];
            const kr = goal.keyResults.find((k) => k.id === r.krId);
            if (!kr) continue;

            if (r.status === 'ok' && r.current !== undefined) {
              kr.current = r.current;
              kr.progress = krProgress(kr.start, kr.target, r.current);
              kr.status = goalStatus(kr.progress);
              kr.syncError = undefined;
              kr.lastSyncAt = new Date().toISOString();

              const shouldRecord = isMonitorActive(goal.monitorUntil)
                || goal.clientIds?.some((cid) => isMonitorActive(s.clients.find((c) => c.id === cid)?.monitorUntil));
              if (shouldRecord) {
                if (!kr.history) kr.history = [];
                kr.history.push({
                  timestamp: new Date().toISOString(),
                  value: r.current,
                  actor: 'system',
                  source: 'sync',
                });
                kr.history = pruneHistory(kr.history);
              }
            } else {
              kr.syncError = r.error;
            }
            kr.syncStatus = r.status;
            touchedGoals.add(goalIdx);
          }

          for (const idx of touchedGoals) {
            goals[idx] = recalcGoal(goals[idx]);
          }
          return { goals };
        }),

      setKPIs: (kpis) => set({ kpis }),

      addTask: (task) => {
        set((s) => ({ tasks: [task, ...s.tasks] }));
        bridgePost('/api/tasks', task).catch(bridgeWriteFailed);
      },
      setTasks: (tasks) => set({ tasks }),

      moveTask: (id, status) => {
        set((s) => ({
          tasks: s.tasks.map((t) => (t.id === id ? { ...t, status } : t)),
        }));
        putVersioned('tasks', id);
      },

      toggleSubtask: (taskId, subtaskIndex) => {
        set((s) => ({
          tasks: s.tasks.map((t) => {
            if (t.id !== taskId) return t;
            const subtasks = [...t.subtasks];
            subtasks[subtaskIndex] = { ...subtasks[subtaskIndex], done: !subtasks[subtaskIndex].done };
            return { ...t, subtasks };
          }),
        }));
        putVersioned('tasks', taskId);
      },

      addBulkTasks: (newTasks) => {
        set((s) => ({ tasks: [...newTasks, ...s.tasks] }));
        for (const t of newTasks) {
          bridgePost('/api/tasks', t).catch(bridgeWriteFailed);
        }
      },

      updateTask: (id, updates) => {
        set((s) => ({
          tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...updates } : t)),
        }));
        putVersioned('tasks', id);
      },

      deleteTask: (id) => {
        set((s) => ({
          tasks: s.tasks.filter((t) => t.id !== id),
        }));
        bridgeDelete(`/api/tasks/${id}`).catch(bridgeWriteFailed);
      },

      updateGoal: async (id, updates) => {
        const previous = get().goals.find((g) => g.id === id);
        set((s) => {
          const goals = structuredClone(s.goals);
          const idx = goals.findIndex((g) => g.id === id);
          if (idx === -1) return {};
          goals[idx] = recalcGoal({ ...goals[idx], ...updates });
          return { goals };
        });
        const optimistic = get().goals.find((g) => g.id === id);
        const result = await putVersioned('goals', id);
        if (!result.ok && previous) {
          // A poll, conflict response or newer edit may already have replaced it.
          set((s) => ({ goals: s.goals.map((g) => g.id === id && sameContent(g, optimistic) ? { ...previous, version: g.version } : g) }));
        }
        return result;
      },

      setPeriodArchived: (period, archived) => {
        const ids = get().goals.filter((g) => g.period === period && !!g.archived !== archived).map((g) => g.id);
        set((s) => ({
          goals: s.goals.map((g) => (ids.includes(g.id) ? { ...g, archived } : g)),
        }));
        // Same convention as every other mutation: the write is fired, failures toast.
        for (const id of ids) void putVersioned('goals', id);
        return ids;
      },

      deleteGoal: (id) => {
        set((s) => ({
          goals: s.goals.filter((g) => g.id !== id),
        }));
        bridgeDelete(`/api/goals/${id}`).catch(bridgeWriteFailed);
      },

      addClient: (client) => {
        set((s) => ({ clients: [...s.clients, client] }));
        bridgePost('/api/clients', client).catch(bridgeWriteFailed);
      },

      updateClient: (id, updates) => {
        set((s) => {
          const oldClient = s.clients.find((c) => c.id === id);
          const connectionChanged = updates.connectionId !== undefined && oldClient && oldClient.connectionId !== updates.connectionId;
          const nextConnectionId = typeof updates.connectionId === 'string' ? updates.connectionId : undefined;
          const updatedClients = s.clients.map((c) => {
            if (c.id !== id) return c;
            return {
              ...c,
              ...updates,
              ...(connectionChanged ? { channels: [] } : {}),
            };
          });
          // If connectionId changed, rebind existing live KRs for this client's goals
          if (connectionChanged && oldClient) {
            const goals = structuredClone(s.goals);
            const tasks = structuredClone(s.tasks);
            for (const goal of goals) {
              if (!goal.clientIds?.includes(id)) continue;
              for (const kr of goal.keyResults) {
                if (kr.liveConfig && kr.liveConfig.connectionId === oldClient.connectionId) {
                  kr.liveConfig.connectionId = nextConnectionId ?? '';
                  kr.syncStatus = 'pending';
                  kr.syncError = undefined;
                }
              }
              if (goal.channelScope?.type === 'selected') {
                goal.channelScope.channels = goal.channelScope.channels.filter((channel) => channel.clientId !== id);
                if (goal.channelScope.channels.length === 0) {
                  goal.channelScope = { type: 'all' };
                }
              }
            }
            for (const task of tasks) {
              if (!task.clientIds?.includes(id) || task.channelScope?.type !== 'selected') continue;
              task.channelScope.channels = task.channelScope.channels.filter((channel) => channel.clientId !== id);
              if (task.channelScope.channels.length === 0) {
                task.channelScope = { type: 'all' };
              }
            }
            return { clients: updatedClients, goals, tasks };
          }
          return { clients: updatedClients };
        });
        const full = get().clients.find((c) => c.id === id);
        if (full) bridgePut(`/api/clients/${id}`, full).catch(bridgeWriteFailed);
      },

      deleteClient: (id, cascade) => {
        set((s) => ({
          clients: s.clients.filter((c) => c.id !== id),
          goals: cascade
            ? s.goals.filter((g) => !(g.clientIds?.includes(id) && g.clientIds.length === 1))
            : s.goals.map((g) => {
                if (!g.clientIds?.includes(id)) return g;
                const remaining = g.clientIds.filter((cid) => cid !== id);
                return remaining.length === 0
                  ? { ...g, clientIds: undefined, channelScope: undefined, templateId: undefined }
                  : { ...g, clientIds: remaining };
              }),
          tasks: cascade
            ? s.tasks.filter((t) => !(t.clientIds?.includes(id) && t.clientIds.length === 1))
            : s.tasks.map((t) => {
                if (!t.clientIds?.includes(id)) return t;
                const remaining = t.clientIds.filter((cid) => cid !== id);
                return remaining.length === 0
                  ? { ...t, clientIds: undefined, channelScope: undefined }
                  : { ...t, clientIds: remaining };
              }),
          users: s.users.map((u) => u.clientIds?.includes(id)
            ? { ...u, clientIds: u.clientIds.filter((cid) => cid !== id) }
            : u),
          teams: s.teams.map((t) => t.clientIds?.includes(id)
            ? { ...t, clientIds: t.clientIds.filter((cid) => cid !== id) }
            : t),
        }));
        // The bridge unlinks (or with cascade deletes) the goals and tasks itself
        bridgeDelete(`/api/clients/${id}${cascade ? '?cascade=1' : ''}`).catch(bridgeWriteFailed);
      },

      addUser: (user) => {
        set((s) => ({ users: [...s.users, user] }));
        bridgePost('/api/users', user).catch(bridgeWriteFailed);
      },

      updateUser: (id, updates) => {
        set((s) => ({
          users: s.users.map((u) => (u.id === id ? { ...u, ...updates } : u)),
        }));
        const full = get().users.find((u) => u.id === id);
        if (full) bridgePut(`/api/users/${id}`, full).catch(bridgeWriteFailed);
      },

      deleteUser: (id, reassignTo) => {
        const current = get().users;
        if (current.length <= 1) return;
        const target = reassignTo ?? current.find((u) => u.id !== id)?.id;
        if (target === undefined) return;
        set((s) => {
          return {
            users: s.users.filter((u) => u.id !== id),
            tasks: s.tasks.map((t) => (t.assignee === id ? { ...t, assignee: target } : t)),
            goals: s.goals.map((g) => (g.owner === id ? { ...g, owner: target } : g)),
            teams: s.teams.map((t) => ({
              ...t,
              members: t.members.filter((m) => m !== id),
              leadId: t.leadId === id ? undefined : t.leadId,
            })),
          };
        });
        // The bridge moves the goals and tasks in the same transaction as the delete
        bridgeDelete(`/api/users/${id}?reassignTo=${target}`).catch(bridgeWriteFailed);
      },

      addTeam: (team) => {
        set((s) => ({ teams: [...s.teams, team] }));
        bridgePost('/api/teams', team).catch(bridgeWriteFailed);
      },

      updateTeam: (id, updates) => {
        set((s) => ({
          teams: s.teams.map((t) => {
            if (t.id !== id) return t;
            const updated = { ...t, ...updates };
            if (updated.leadId !== undefined && !updated.members.includes(updated.leadId)) {
              updated.leadId = undefined;
            }
            return updated;
          }),
        }));
        const full = get().teams.find((t) => t.id === id);
        if (full) bridgePut(`/api/teams/${id}`, full).catch(bridgeWriteFailed);
      },

      deleteTeam: (id) => {
        set((s) => ({
          teams: s.teams.filter((t) => t.id !== id),
        }));
        bridgeDelete(`/api/teams/${id}`).catch(bridgeWriteFailed);
      },

      addGoalTemplate: (template) => {
        set((s) => ({ goalTemplates: [...s.goalTemplates, template] }));
        bridgePost('/api/goal-templates', template).catch(bridgeWriteFailed);
      },

      updateGoalTemplate: (id, updates) => {
        set((s) => ({
          goalTemplates: s.goalTemplates.map((t) => (t.id === id ? { ...t, ...updates } : t)),
        }));
        const full = get().goalTemplates.find((t) => t.id === id);
        if (full) bridgePut(`/api/goal-templates/${id}`, full).catch(bridgeWriteFailed);
      },

      deleteGoalTemplate: (id, cascade) => {
        set((s) => ({
          goalTemplates: s.goalTemplates.filter((t) => t.id !== id),
          goals: cascade
            ? s.goals.filter((g) => g.templateId !== id)
            : s.goals.map((g) => g.templateId === id ? { ...g, templateId: undefined } : g),
        }));
        bridgeDelete(`/api/goal-templates/${id}${cascade ? '?cascade=1' : ''}`).catch(bridgeWriteFailed);
      },

      materializeTemplate: (templateId, clientIds, ownerIndex = 0) => {
        if (!hasFeature('fleet', getRuntimeMode())) return;
        const s = get();
        const template = s.goalTemplates.find((t) => t.id === templateId);
        if (!template) return;
        const existingPairs = new Set(
          s.goals
            .filter((g) => g.templateId === templateId)
            .flatMap((g) => g.clientIds ?? []),
        );
        const newGoals: Goal[] = [];
        for (const clientId of clientIds) {
          if (existingPairs.has(clientId)) continue;
          const client = s.clients.find((c) => c.id === clientId);
          if (!client) continue;
          const overrides = client.sqlOverrides?.[templateId] || {};
          newGoals.push({
            id: crypto.randomUUID(),
            title: `${template.title} — ${client.name}`,
            status: 'behind',
            progress: 0,
            owner: ownerIndex,
            channel: 0,
            period: template.period,
            clientIds: [clientId],
            channelScope: { type: 'all' },
            templateId,
            keyResults: template.krTemplates.map((krt) => ({
              id: crypto.randomUUID(),
              title: krt.title,
              start: krt.start,
              target: krt.target,
              current: krt.start,
              progress: 0,
              status: 'behind' as const,
              krTemplateId: krt.id,
              liveConfig: {
                connectionId: client.connectionId,
                sql: overrides[krt.id] || krt.sql,
                unit: krt.unit,
                direction: krt.direction,
                timeframeDays: krt.timeframeDays,
              },
              syncStatus: 'pending' as const,
            })),
          });
        }
        if (newGoals.length === 0) return;
        set((cur) => ({ goals: [...newGoals, ...cur.goals] }));
        for (const goal of newGoals) {
          bridgePost('/api/goals', goal).catch(bridgeWriteFailed);
        }
      },

      syncTemplateToGoals: (templateId) => {
        if (!hasFeature('fleet', getRuntimeMode())) return;
        set((s) => {
          const template = s.goalTemplates.find((t) => t.id === templateId);
          if (!template) return {};
          const goals = structuredClone(s.goals);
          const templateKRIds = new Set(template.krTemplates.map((krt) => krt.id));
          for (const goal of goals) {
            if (goal.templateId !== templateId) continue;
            const primaryClientId = goal.clientIds?.[0];
            const client = primaryClientId ? s.clients.find((c) => c.id === primaryClientId) : undefined;
            const overrides = client?.sqlOverrides?.[templateId] || {};

            // Update existing and add new KRs
            for (const krt of template.krTemplates) {
              const existing = goal.keyResults.find((kr) => kr.krTemplateId === krt.id);
              if (existing) {
                // Sync all template-managed fields
                existing.title = krt.title;
                existing.start = krt.start;
                existing.target = krt.target;
                if (existing.liveConfig) {
                  existing.liveConfig.sql = overrides[krt.id] || krt.sql;
                  existing.liveConfig.unit = krt.unit;
                  existing.liveConfig.direction = krt.direction;
                  existing.liveConfig.timeframeDays = krt.timeframeDays;
                  // Rebind to current client connection
                  if (client?.connectionId) {
                    existing.liveConfig.connectionId = client.connectionId;
                  }
                }
                // Recalc progress with potentially new start/target
                existing.progress = krProgress(existing.start, existing.target, existing.current);
                existing.status = goalStatus(existing.progress);
              } else {
                goal.keyResults.push({
                  id: crypto.randomUUID(),
                  title: krt.title,
                  start: krt.start,
                  target: krt.target,
                  current: krt.start,
                  progress: 0,
                  status: 'behind',
                  krTemplateId: krt.id,
                  liveConfig: {
                    connectionId: client?.connectionId || '',
                    sql: overrides[krt.id] || krt.sql,
                    unit: krt.unit,
                    direction: krt.direction,
                    timeframeDays: krt.timeframeDays,
                  },
                  syncStatus: 'pending',
                });
              }
            }

            // Remove KRs no longer in the template
            goal.keyResults = goal.keyResults.filter(
              (kr) => !kr.krTemplateId || templateKRIds.has(kr.krTemplateId),
            );

            // Recalculate goal-level progress after KR changes
            const updated = recalcGoal(goal);
            goal.progress = updated.progress;
            goal.status = updated.status;
          }
          return { goals };
        });
        for (const goal of get().goals.filter((g) => g.templateId === templateId)) {
          putVersioned('goals', goal.id);
        }
      },

      // Bridge sync actions
      _initFromBridge: (state) => set(() => ({
        goals: (state.goals ?? []).map(withRecomputedProgress),
        tasks: state.tasks ?? [],
        kpis: state.kpis ?? [],
        clients: state.clients ?? [],
        users: state.users ?? [],
        teams: state.teams ?? [],
        goalTemplates: state.goalTemplates ?? [],
      })),

      _mergeChanges: (changes) => set((state) => {
        const result: Partial<Pick<AppStore, 'goals' | 'tasks' | 'kpis' | 'clients' | 'users' | 'teams' | 'goalTemplates'>> = {};

        // ADR-B4 (F6): removals first, then the rows — an id in both was deleted
        // and recreated on the bridge, and the recreated row must win.
        const d = changes.deletions;
        const drop = <T,>(arr: T[], ids: string[] | undefined, key: (x: T) => string): T[] => {
          if (!ids?.length) return arr;
          const gone = new Set(ids);
          const kept = arr.filter((x) => !gone.has(key(x)));
          return kept.length === arr.length ? arr : kept;
        };
        const s = d ? {
          ...state,
          goals: drop(state.goals, d.goals, (g) => g.id),
          tasks: drop(state.tasks, d.tasks, (t) => t.id),
          clients: drop(state.clients, d.clients, (c) => c.id),
          users: drop(state.users, d.users, (u) => String(u.id)),
          teams: drop(state.teams, d.teams, (t) => t.id),
          goalTemplates: drop(state.goalTemplates, d.goalTemplates, (t) => t.id),
          kpis: drop(state.kpis, d.kpis, (k) => k.name),
        } : state;
        if (d) {
          if (s.goals !== state.goals) result.goals = s.goals;
          if (s.tasks !== state.tasks) result.tasks = s.tasks;
          if (s.clients !== state.clients) result.clients = s.clients;
          if (s.users !== state.users) result.users = s.users;
          if (s.teams !== state.teams) result.teams = s.teams;
          if (s.goalTemplates !== state.goalTemplates) result.goalTemplates = s.goalTemplates;
          if (s.kpis !== state.kpis) result.kpis = s.kpis;
        }

        if (changes.goals) {
          const changedMap = new Map(changes.goals.map((g) => [g.id, withRecomputedProgress(g)]));
          const merged = s.goals.map((g) => changedMap.get(g.id) ?? g);
          const existingIds = new Set(s.goals.map((g) => g.id));
          for (const g of changes.goals) {
            if (!existingIds.has(g.id)) merged.push(changedMap.get(g.id) ?? g);
          }
          result.goals = merged;
        }

        if (changes.tasks) {
          const changedMap = new Map(changes.tasks.map((t) => [t.id, t]));
          const merged = s.tasks.map((t) => changedMap.get(t.id) ?? t);
          const existingIds = new Set(s.tasks.map((t) => t.id));
          for (const t of changes.tasks) {
            if (!existingIds.has(t.id)) merged.push(t);
          }
          result.tasks = merged;
        }

        if (changes.kpis) {
          const changedMap = new Map(changes.kpis.map((k) => [k.name, k]));
          const merged = s.kpis.map((k) => changedMap.get(k.name) ?? k);
          const existingNames = new Set(s.kpis.map((k) => k.name));
          for (const k of changes.kpis) {
            if (!existingNames.has(k.name)) merged.push(k);
          }
          result.kpis = merged;
        }

        if (changes.clients) {
          const changedMap = new Map(changes.clients.map((c) => [c.id, c]));
          const merged = s.clients.map((c) => changedMap.get(c.id) ?? c);
          const existingIds = new Set(s.clients.map((c) => c.id));
          for (const c of changes.clients) {
            if (!existingIds.has(c.id)) merged.push(c);
          }
          result.clients = merged;
        }

        if (changes.users) {
          const changedMap = new Map(changes.users.map((u) => [u.id, u]));
          const merged = s.users.map((u) => changedMap.get(u.id) ?? u);
          const existingIds = new Set(s.users.map((u) => u.id));
          for (const u of changes.users) {
            if (!existingIds.has(u.id)) merged.push(u);
          }
          result.users = merged;
        }

        if (changes.teams) {
          const changedMap = new Map(changes.teams.map((t) => [t.id, t]));
          const merged = s.teams.map((t) => changedMap.get(t.id) ?? t);
          const existingIds = new Set(s.teams.map((t) => t.id));
          for (const t of changes.teams) {
            if (!existingIds.has(t.id)) merged.push(t);
          }
          result.teams = merged;
        }

        if (changes.goalTemplates) {
          const changedMap = new Map(changes.goalTemplates.map((t) => [t.id, t]));
          const merged = s.goalTemplates.map((t) => changedMap.get(t.id) ?? t);
          const existingIds = new Set(s.goalTemplates.map((t) => t.id));
          for (const t of changes.goalTemplates) {
            if (!existingIds.has(t.id)) merged.push(t);
          }
          result.goalTemplates = merged;
        }

        return result;
      }),
      };
    },
    {
      name: 'broadcastokr-data',
      version: 1,
      storage: {
        getItem: (name) => {
          const value = localStorage.getItem(name);
          return value ? JSON.parse(value) : null;
        },
        setItem: (name, value) => {
          try {
            localStorage.setItem(name, JSON.stringify(value));
          } catch (e) {
            if (e instanceof DOMException && e.name === 'QuotaExceededError') {
              console.warn('localStorage quota exceeded — state not persisted');
              window.dispatchEvent(new CustomEvent('storage-quota-exceeded'));
            } else {
              throw e;
            }
          }
        },
        removeItem: (name) => localStorage.removeItem(name),
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.goals = migrateKRIds(state.goals);
          const migrated = migrateClientChannelScopes(state.goals, state.tasks, state.clients);
          state.goals = migrated.goals;
          state.tasks = migrated.tasks;
          if (!state.users || state.users.length === 0) {
            state.users = createInitialUsers();
          }
          if (!state.teams || state.teams.length === 0) {
            state.teams = createInitialTeams();
          }
        }
      },
    },
  ),
);
