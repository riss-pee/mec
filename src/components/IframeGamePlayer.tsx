import React, { useEffect, useState } from 'react';
import { Lock, ArrowUpRight } from 'lucide-react';
import { getAuthorizedGameEmbed } from '../features/courses/services/courseService';
import { GameEmbedConfig } from '../features/courses/types';
import { useAuth } from '../features/auth/AuthContext';
import { recordCompletedActivity } from '../features/dashboard/services/progressService';
import { ZirnaGameEventPayload } from '../utils/gameBridge';
import { toast } from 'sonner';

interface IframeGamePlayerProps {
  gameId: string;
  title: string;
  onOpenCourses?: () => void;
}

export const IframeGamePlayer: React.FC<IframeGamePlayerProps> = ({
  gameId,
  title,
  onOpenCourses,
}) => {
  const { user } = useAuth();
  const [isLoading, setIsLoading] = useState(true);
  const [allowed, setAllowed] = useState(false);
  const [config, setConfig] = useState<GameEmbedConfig | null>(null);

  useEffect(() => {
    let active = true;
    getAuthorizedGameEmbed(gameId)
      .then((res) => {
        if (!active) return;
        setAllowed(res.allowed);
        setConfig(res.config);
      })
      .catch(() => {
        if (!active) return;
        setAllowed(false);
        setConfig(null);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [gameId]);

  // postMessage bridge: receive score & completion events from embedded game
  useEffect(() => {
    if (!config) return;
    let allowedOrigin = window.location.origin;
    try {
      allowedOrigin = new URL(config.iframeUrl, window.location.origin).origin;
    } catch {
      allowedOrigin = window.location.origin;
    }

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== allowedOrigin && event.origin !== window.location.origin) return;
      const data = event.data as Partial<ZirnaGameEventPayload> | null;
      if (!data || data.type !== 'ZIRNA_GAME_EVENT') return;
      if (typeof data.score !== 'number' || typeof data.maxScore !== 'number') return;

      const activityName = data.activityName || `${title} Challenge`;
      if (user?.id) {
        recordCompletedActivity({
          mode: 'solo',
          moduleId: gameId,
          moduleTitle: title,
          activityId: `${gameId}-iframe`,
          activityName,
          answer: String(data.score),
          completionId: `${gameId}-${Date.now()}`,
        }).catch(() => {});
      }
      if (data.completed) {
        toast.success(`Completed ${activityName}: ${data.score}/${data.maxScore}`);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [config, gameId, title, user?.id]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[70vh]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-black border-t-[#FFD166] rounded-full animate-spin" />
          <div className="text-xs font-mono font-bold text-black">
            Verifying backend access &amp; loading {title}...
          </div>
        </div>
      </div>
    );
  }

  if (!allowed || !config) {
    return (
      <div className="flex items-center justify-center min-h-[70vh] px-4">
        <div className="max-w-md w-full bg-white border-3 border-black rounded-2xl p-8 text-center shadow-[6px_6px_0px_#000]">
          <div className="w-12 h-12 rounded-xl bg-amber-200 border-2 border-black flex items-center justify-center mx-auto mb-4">
            <Lock className="w-6 h-6 text-black" />
          </div>
          <h2 className="text-xl font-black text-slate-900">Paid STEM Game</h2>
          <p className="text-sm text-slate-600 mt-2">
            <strong>{title}</strong> is marked as paid content on the backend. Access will unlock automatically once payment checkout is enabled.
          </p>
          {onOpenCourses && (
            <button
              onClick={onOpenCourses}
              className="mt-5 inline-flex items-center gap-2 px-4 py-2.5 bg-[#FFD166] border-2 border-black rounded-xl font-black text-xs font-mono uppercase shadow-[3px_3px_0px_#000] cursor-pointer"
            >
              Browse Course Library
              <ArrowUpRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full flex-1 flex flex-col bg-white pb-16">
      <iframe
        key={config.gameId}
        src={config.iframeUrl}
        title={title}
        sandbox={config.sandboxFlags}
        allow="autoplay; fullscreen"
        className="w-full flex-1 min-h-[calc(100vh-120px)] border-0 bg-white"
      />
    </div>
  );
};
