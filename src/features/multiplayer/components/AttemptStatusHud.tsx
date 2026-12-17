import React, { useEffect, useState } from 'react';
import { Clock, ShieldCheck, AlertTriangle, Play } from 'lucide-react';
import {
  IssuedAttemptSnapshot,
  issueLearningAttempt,
  subscribeToAttemptUpdates,
} from '../../dashboard/services/progressService';
import { getActiveCloudSessionId } from '../../classroom/services/classroomService';
import { useAuth } from '../../auth/AuthContext';
import { useTranslation } from '../../../i18n';
import { toast } from 'sonner';

interface AttemptStatusHudProps {
  moduleId: string;
  soloActivityId?: string;
  classroomActivityId: string;
  isTeamMode: boolean;
}

const formatCountdown = (secondsLeft: number): string => {
  const clamped = Math.max(0, Math.floor(secondsLeft));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

export const AttemptStatusHud: React.FC<AttemptStatusHudProps> = ({
  moduleId,
  soloActivityId,
  classroomActivityId,
  isTeamMode,
}) => {
  const { isAuthenticated } = useAuth();
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState<IssuedAttemptSnapshot | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [isStarting, setIsStarting] = useState(false);

  useEffect(() => {
    setAttempt(null);
    setSecondsLeft(0);
    const unsub = subscribeToAttemptUpdates((snapshot) => {
      if (snapshot.moduleId !== moduleId) return;
      setAttempt(snapshot);
      const diff = Math.max(0, Math.floor((Date.parse(snapshot.expiresAt) - Date.now()) / 1000));
      setSecondsLeft(Number.isFinite(diff) ? diff : 0);
    });
    return unsub;
  }, [moduleId]);

  useEffect(() => {
    if (!attempt?.expiresAt) return;
    const updateTick = () => {
      const diff = Math.max(0, Math.floor((Date.parse(attempt.expiresAt) - Date.now()) / 1000));
      setSecondsLeft(Number.isFinite(diff) ? diff : 0);
    };
    updateTick();
    const timer = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(timer);
  }, [attempt?.expiresAt]);

  const activeSessionId = getActiveCloudSessionId();
  const targetMode: 'solo' | 'classroom' = isTeamMode && activeSessionId ? 'classroom' : 'solo';
  const targetActivityId = targetMode === 'classroom' ? classroomActivityId : soloActivityId;

  const handleStartTimedAttempt = async () => {
    if (!targetActivityId) {
      toast.info('Join a classroom session or launch a collaborative challenge to start a timed attempt.');
      return;
    }
    setIsStarting(true);
    try {
      await issueLearningAttempt(
        moduleId,
        targetActivityId,
        targetMode,
        targetMode === 'classroom' ? activeSessionId : null
      );
      toast.success('Timed server attempt active.');
    } catch (err: any) {
      toast.error(err?.message || 'Unable to start server attempt.');
    } finally {
      setIsStarting(false);
    }
  };

  const isExpired = Boolean(attempt && secondsLeft <= 0);

  return (
    <div className="bg-[#FFFDF5] border-b-2 border-black px-4 py-2 font-mono text-xs select-none">
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black text-[#FFD166] font-black text-[10px] uppercase">
            <ShieldCheck className="w-3 h-3" />
            <span>{t.attemptHud.label}</span>
          </span>

          {attempt ? (
            <>
              <span className="font-black text-black">
                {t.attemptHud.attemptPrefix} #{attempt.attemptNumber}
                {attempt.maxAttempts ? ` ${t.attemptHud.of} ${attempt.maxAttempts}` : ''}
              </span>
              <span className="text-slate-400">•</span>
              <span
                className={`inline-flex items-center gap-1 font-black px-2 py-0.5 rounded border border-black ${
                  isExpired
                    ? 'bg-rose-100 text-rose-800'
                    : secondsLeft <= 60
                      ? 'bg-amber-200 text-amber-950'
                      : 'bg-[#E6FCF5] text-emerald-900'
                }`}
              >
                {isExpired ? <AlertTriangle className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                <span>
                  {isExpired ? t.attemptHud.expired : `${formatCountdown(secondsLeft)} ${t.attemptHud.remaining}`}
                </span>
              </span>
            </>
          ) : (
            <span className="text-slate-600 text-[11px] font-bold">{t.attemptHud.readyPrompt}</span>
          )}
        </div>

        {isAuthenticated && targetActivityId && !attempt && (
          <button
            type="button"
            disabled={isStarting}
            onClick={handleStartTimedAttempt}
            className="retro-btn px-2.5 py-1 rounded bg-[#FFD166] hover:bg-[#ffc947] border border-black font-black text-[10px] text-black shadow-[1px_1px_0px_#000] flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3 h-3 fill-black" />
            <span>{isStarting ? '...' : t.attemptHud.startBtn}</span>
          </button>
        )}
      </div>
    </div>
  );
};
