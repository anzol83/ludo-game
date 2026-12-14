import { usePageTitle } from '../app/usePageTitle.ts';
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useMusicScene } from '../audio/useMusicScene.ts';
import { useConnectionStore } from '../stores/connectionStore.ts';
import { GuestSetupForm } from '../online/components/GuestSetupForm.tsx';
import { PageShell } from '../online/components/PageShell.tsx';
import { useRoom } from '../online/stores/roomStore.ts';

/** Step 1 of "Play with Friends": who are you? Then the room is created on the server. */
export function NewRoomPage() {
  const navigate = useNavigate();
  const phase = useRoom((s) => s.phase);
  const error = useRoom((s) => s.error);
  const create = useRoom((s) => s.create);
  useMusicScene('lobby');
  usePageTitle('New room');
  // Online pages open the game-server connection (the landing page never does).
  const connect = useConnectionStore((s) => s.connect);
  useEffect(() => connect(), [connect]);

  return (
    <PageShell onBack={() => void navigate('/')} title="New room">
      <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight">Who’s playing?</h1>
      <p className="mb-6 mt-1 text-ink-soft">No account needed. This stays on this tab only.</p>
      <GuestSetupForm
        submitLabel="Create room"
        busy={phase === 'joining'}
        error={phase === 'idle' ? (error?.message ?? null) : null}
        onSubmit={(profile) =>
          void create(profile).then((code) => {
            if (code) void navigate(`/room/${code}`, { replace: true });
          })
        }
      />
    </PageShell>
  );
}
