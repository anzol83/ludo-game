import { create } from 'zustand';
import { socket } from '../lib/socket.ts';

export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline';

interface ConnectionState {
  status: ConnectionStatus;
  latencyMs: number | null;
  serverVersion: string | null;
  connect: () => void;
  measureLatency: () => Promise<void>;
}

let listenersBound = false;

export const useConnectionStore = create<ConnectionState>()((set, get) => ({
  status: 'idle',
  latencyMs: null,
  serverVersion: null,

  connect: () => {
    if (!listenersBound) {
      listenersBound = true;
      socket.on('connect', () => {
        set({ status: 'connected' });
        void get().measureLatency();
      });
      socket.on('disconnect', () => set({ status: 'reconnecting', latencyMs: null }));
      socket.on('connect_error', () => set({ status: 'offline', latencyMs: null }));
      socket.io.on('reconnect_attempt', () => set({ status: 'reconnecting' }));
      socket.on('system:welcome', ({ version }) => set({ serverVersion: version }));

      // A dropped mobile connection often leaves the WebSocket silently open until
      // the heartbeat times out. Use the browser's own network signals to react now.
      window.addEventListener('offline', () => set({ status: 'reconnecting', latencyMs: null }));
      window.addEventListener('online', () => {
        set({ status: 'reconnecting' });
        // Drop the possibly-dead transport so Socket.IO reconnects (and recovers the session) immediately.
        if (socket.connected) socket.io.engine.close();
        else socket.connect();
      });
    }
    if (!socket.connected) {
      set({ status: 'connecting' });
      socket.connect();
    }
  },

  measureLatency: async () => {
    const sentAt = Date.now();
    try {
      const result = await socket.timeout(3000).emitWithAck('system:ping', { sentAt });
      if (result.ok) set({ latencyMs: Date.now() - result.data.sentAt });
    } catch {
      set({ latencyMs: null });
    }
  },
}));
