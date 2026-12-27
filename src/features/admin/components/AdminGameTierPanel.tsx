import React, { useEffect, useState } from 'react';
import { Gamepad2, Lock, Globe } from 'lucide-react';
import { getGameCatalog, updateGameAccessTier } from '../../courses/services/courseService';
import { BackendGame } from '../../courses/types';
import { ContentAccessTier } from '../../../types/payments';
import { toast } from 'sonner';

export const AdminGameTierPanel: React.FC = () => {
  const [games, setGames] = useState<BackendGame[]>([]);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const loadGames = () => {
    getGameCatalog()
      .then(setGames)
      .catch(() => setGames([]));
  };

  useEffect(() => {
    loadGames();
  }, []);

  const handleToggle = async (game: BackendGame) => {
    const nextTier: ContentAccessTier = game.accessTier === 'paid' ? 'free' : 'paid';
    setUpdatingId(game.id);
    try {
      await updateGameAccessTier(game.id, nextTier);
      setGames((prev) =>
        prev.map((g) => (g.id === game.id ? { ...g, accessTier: nextTier } : g))
      );
      toast.success(`${game.title} is now ${nextTier.toUpperCase()}.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not update game tier.');
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="mb-6 bg-[#131823] border border-slate-800 rounded-2xl p-5 text-slate-100">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Gamepad2 className="w-5 h-5 text-emerald-400" />
          <div>
            <h3 className="text-sm font-bold text-white">
              Backend Game Access Control (Free vs. Paid)
            </h3>
            <p className="text-xs text-slate-400">
              Controls whether each iframe-hosted game in <code className="text-slate-300">public.games</code> is free or requires paid entitlement.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {games.map((game) => (
          <div
            key={game.id}
            className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="text-xs font-bold text-white truncate">{game.title}</div>
              <div className="text-[11px] font-mono text-slate-400">MOD {game.number}</div>
            </div>

            <button
              type="button"
              disabled={updatingId === game.id}
              onClick={() => handleToggle(game)}
              className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                game.accessTier === 'paid'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30'
                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30'
              }`}
            >
              {game.accessTier === 'paid' ? (
                <Lock className="w-3.5 h-3.5" />
              ) : (
                <Globe className="w-3.5 h-3.5" />
              )}
              <span>{game.accessTier === 'paid' ? 'Paid' : 'Free'}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
