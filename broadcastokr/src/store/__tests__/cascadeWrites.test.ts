import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../bridgeSync', () => ({
  bridgePost: vi.fn().mockResolvedValue({ ok: true }),
  bridgePut: vi.fn().mockResolvedValue({ ok: true }),
  bridgePutEntity: vi.fn().mockResolvedValue(undefined),
  bridgeDelete: vi.fn().mockResolvedValue({ ok: true }),
  bridgeWriteFailed: vi.fn(),
}));

import { useStore } from '../store';
import { bridgeDelete } from '../bridgeSync';
import type { User } from '../../types';

// The bridge does the cascade (bridge/cascades.cjs); the store has to tell it
// which one the person chose. Before 2026-12-11 only the bare DELETE went out.
const user = (id: number, name: string): User =>
  ({ id, name, role: 'member', av: name[0], color: '#000', dept: '', title: '' }) as User;

describe('cascading deletes carry the choice to the bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useStore.setState({ users: [user(1, 'Ann'), user(2, 'Bert'), user(3, 'Cas')], goalTemplates: [], clients: [] });
  });

  it('deleteUser sends who takes over the goals and tasks', () => {
    useStore.getState().deleteUser(1, 3);
    expect(bridgeDelete).toHaveBeenCalledWith('/api/users/1?reassignTo=3');
  });

  it('deleteUser without a choice sends the same fallback the store applies locally', () => {
    useStore.getState().deleteUser(1, null);
    expect(bridgeDelete).toHaveBeenCalledWith('/api/users/1?reassignTo=2');
  });

  it('the last user is not deleted, locally or on the bridge', () => {
    useStore.setState({ users: [user(1, 'Ann')] });
    useStore.getState().deleteUser(1, null);
    expect(bridgeDelete).not.toHaveBeenCalled();
    expect(useStore.getState().users).toHaveLength(1);
  });

  it('deleteGoalTemplate and deleteClient say whether the goals go too', () => {
    useStore.getState().deleteGoalTemplate('tpl-1', true);
    useStore.getState().deleteGoalTemplate('tpl-2', false);
    useStore.getState().deleteClient('c1', true);
    useStore.getState().deleteClient('c2', false);
    expect(vi.mocked(bridgeDelete).mock.calls.map((c) => c[0])).toEqual([
      '/api/goal-templates/tpl-1?cascade=1',
      '/api/goal-templates/tpl-2',
      '/api/clients/c1?cascade=1',
      '/api/clients/c2',
    ]);
  });
});
