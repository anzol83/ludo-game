import type { ReactionEmoji } from '@ludo/shared';
import { create } from 'zustand';
import { sound } from '../../audio/index.ts';
import { socket } from '../../lib/socket.ts';
import { request } from '../lib/request.ts';
import { useRoom } from './roomStore.ts';

/** How long a reaction bubble stays over someone's avatar. */
const SHOW_MS = 2_200;
/** Local cooldown so a held finger doesn't burn through the server's rate limit. */
const COOLDOWN_MS = 700;

interface ReactionStore {
  /** Latest reaction per player id. */
  byPlayer: Readonly<Record<string, { id: string; emoji: ReactionEmoji }>>;
  coolingDown: boolean;
  send: (emoji: ReactionEmoji) => void;
  clear: () => void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useReactions = create<ReactionStore>()((set, get) => ({
  byPlayer: {},
  coolingDown: false,

  send: (emoji) => {
    if (get().coolingDown) return;
    set({ coolingDown: true });
    setTimeout(() => set({ coolingDown: false }), COOLDOWN_MS);
    // The bubble appears when the server's broadcast comes back, so everyone sees the same thing.
    void request('room:react', { emoji });
  },

  clear: () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    set({ byPlayer: {} });
  },
}));

socket.on('room:reaction', (reaction) => {
  if (!useRoom.getState().room?.players.some((p) => p.id === reaction.playerId)) return;
  useReactions.setState((s) => ({ byPlayer: { ...s.byPlayer, [reaction.playerId]: { id: reaction.id, emoji: reaction.emoji } } }));
  sound.reaction();
  const existing = timers.get(reaction.playerId);
  if (existing) clearTimeout(existing);
  timers.set(
    reaction.playerId,
    setTimeout(() => {
      timers.delete(reaction.playerId);
      useReactions.setState((s) => {
        if (s.byPlayer[reaction.playerId]?.id !== reaction.id) return s;
        const { [reaction.playerId]: _gone, ...rest } = s.byPlayer;
        return { byPlayer: rest };
      });
    }, SHOW_MS),
  );
});
