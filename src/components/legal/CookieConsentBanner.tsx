import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ShieldCheck, Cookie, Sliders } from 'lucide-react';
import { getStoredConsent, saveConsent } from '../../utils/consentManager';
import { LegalViewId } from '../../types/legal';

interface CookieConsentBannerProps {
  onOpenPreferences: () => void;
  onNavigateLegal: (viewId: LegalViewId) => void;
}

export const CookieConsentBanner: React.FC<CookieConsentBannerProps> = ({
  onOpenPreferences,
  onNavigateLegal,
}) => {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const consent = getStoredConsent();
    if (!consent || !consent.hasConsented) {
      const timer = setTimeout(() => {
        setIsVisible(true);
      }, 750);
      return () => clearTimeout(timer);
    }
  }, []);

  const handleAcceptAll = () => {
    saveConsent({
      essential: true,
      functional: true,
      analytics: false,
    });
    setIsVisible(false);
  };

  const handleRejectNonEssential = () => {
    saveConsent({
      essential: true,
      functional: false,
      analytics: false,
    });
    setIsVisible(false);
  };

  if (!isVisible) return null;

  return (
    <AnimatePresence>
      <motion.aside
        role="region"
        aria-label="Storage and Privacy Consent"
        initial={{ y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 80, opacity: 0 }}
        transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
        className="fixed bottom-16 sm:bottom-5 left-3 right-3 sm:left-auto sm:right-6 sm:max-w-lg z-[60] bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-2xl font-sans text-slate-900"
      >
        <div className="flex items-start gap-3">
          <div className="hidden sm:flex w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 items-center justify-center shrink-0 text-emerald-700">
            <Cookie className="w-5 h-5" />
          </div>

          <div className="flex-1 space-y-2">
            <h3 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>Browser Storage &amp; Privacy Notice</span>
            </h3>

            <p className="text-xs leading-relaxed text-slate-600">
              We use browser <code className="bg-slate-100 px-1 rounded">localStorage</code> to save your challenge scores, streaks, and language preferences. We do not use advertising cookies.
            </p>

            <div className="flex items-center gap-3 text-[11px] text-slate-500">
              <button
                onClick={() => onNavigateLegal('cookies')}
                className="underline hover:text-slate-900 font-medium cursor-pointer"
              >
                Cookie &amp; Storage Policy
              </button>
              <span>•</span>
              <button
                onClick={() => onNavigateLegal('privacy')}
                className="underline hover:text-slate-900 font-medium cursor-pointer"
              >
                Privacy Policy
              </button>
            </div>

            <div className="pt-2 flex flex-wrap items-center gap-2 text-xs font-semibold">
              <button
                onClick={handleAcceptAll}
                className="flex-1 min-w-[110px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white transition-transform duration-150 active:scale-[0.98] cursor-pointer text-center"
              >
                Accept All
              </button>

              <button
                onClick={handleRejectNonEssential}
                className="flex-1 min-w-[130px] px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 transition-colors cursor-pointer text-center"
              >
                Reject Non-Essential
              </button>

              <button
                onClick={onOpenPreferences}
                className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center gap-1.5 cursor-pointer"
                title="Customize specific storage preferences"
                aria-label="Customize storage preferences"
              >
                <Sliders className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Preferences</span>
              </button>
            </div>
          </div>
        </div>
      </motion.aside>
    </AnimatePresence>
  );
};
