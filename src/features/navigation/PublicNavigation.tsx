import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ChevronDown, Menu, X } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { useAuth } from '../auth/AuthContext';
import { LegalViewId } from '../../types/legal';
import { toast } from 'sonner';

interface PublicNavigationProps {
  onSelectModule: (id: string) => void;
  onNavigateLegal: (viewId: LegalViewId) => void;
  scrollToSection: (elementId: string) => void;
}

export const PublicNavigation: React.FC<PublicNavigationProps> = ({
  onSelectModule,
  onNavigateLegal,
  scrollToSection,
}) => {
  const { lang, setLang, t } = useTranslation();
  const { openAuthModal } = useAuth();
  const [isResourcesOpen, setIsResourcesOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  return (
    <nav className="sticky top-0 z-40 bg-white/95 backdrop-blur-sm border-b border-slate-200 px-4 sm:px-8 py-3 select-none">
      <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
        {/* MEC Logo & Brand */}
        <div
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          className="flex items-center gap-3 cursor-pointer min-w-0"
        >
          <div className="w-9 h-9 shrink-0 rounded-lg bg-emerald-600 flex items-center justify-center font-bold text-white text-sm tracking-tight shadow-xs">
            MEC
          </div>
          <div className="min-w-0">
            <div className="text-sm sm:text-base font-bold tracking-tight text-slate-900 leading-tight truncate">
              {t.nav.brandTitle}
            </div>
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1.5 truncate">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block shrink-0" />
              <span className="truncate">{t.nav.brandSubtitle}</span>
            </div>
          </div>
        </div>

        {/* Desktop Navigation Links */}
        <div className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-600">
          <button
            onClick={() => {
              window.location.hash = 'games';
            }}
            className="hover:text-emerald-700 transition-colors cursor-pointer"
          >
            Interactive Games
          </button>

          <button
            onClick={() => {
              window.location.hash = 'courses';
            }}
            className="hover:text-emerald-700 transition-colors cursor-pointer"
          >
            Courses
          </button>

          {/* Resources Dropdown */}
          <div className="relative">
            <button
              onClick={() => setIsResourcesOpen(!isResourcesOpen)}
              className="flex items-center gap-1 hover:text-slate-900 transition-colors cursor-pointer"
            >
              <span>{t.nav.resources}</span>
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-150 ${
                  isResourcesOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            <AnimatePresence>
              {isResourcesOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setIsResourcesOpen(false)} />
                  <motion.div
                    initial={{ opacity: 0, y: -6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.98 }}
                    transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
                    className="absolute top-full left-0 mt-2 w-60 bg-white border border-slate-200 rounded-xl shadow-lg p-2 z-40 text-left"
                  >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-2.5 py-1.5">
                      {t.nav.resourcesDropdownTitle}
                    </div>
                    <button
                      onClick={() => {
                        onSelectModule('fraction-zirna');
                        setIsResourcesOpen(false);
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 text-xs font-medium text-slate-700 hover:text-emerald-700 transition-colors cursor-pointer"
                    >
                      Math Puzzle &amp; Slices
                    </button>
                    <button
                      onClick={() => {
                        onSelectModule('symmetry-match');
                        setIsResourcesOpen(false);
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 text-xs font-medium text-slate-700 hover:text-emerald-700 transition-colors cursor-pointer"
                    >
                      Geometry &amp; Symmetry
                    </button>
                    <button
                      onClick={() => {
                        onSelectModule('optics-lab');
                        setIsResourcesOpen(false);
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 text-xs font-medium text-slate-700 hover:text-emerald-700 transition-colors cursor-pointer"
                    >
                      Ray Tracing Physics Lab
                    </button>
                    <button
                      onClick={() => {
                        onSelectModule('abacus-math');
                        setIsResourcesOpen(false);
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 text-xs font-medium text-slate-700 hover:text-emerald-700 transition-colors cursor-pointer"
                    >
                      Soroban Mental Math
                    </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>

          <button
            onClick={() => scrollToSection('learning-experience')}
            className="hover:text-slate-900 transition-colors cursor-pointer"
          >
            {t.nav.theExperience}
          </button>
          <button
            onClick={() => onNavigateLegal('about')}
            className="hover:text-slate-900 transition-colors cursor-pointer"
          >
            {t.nav.about}
          </button>
        </div>

        {/* Right Controls: Language, Log In, Sign Up */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div
            role="radiogroup"
            aria-label="Language Selection"
            className="flex items-center bg-slate-100 rounded-md p-0.5 text-xs font-semibold"
          >
            <button
              role="radio"
              aria-checked={lang === 'EN'}
              onClick={() => {
                setLang('EN');
                toast.success('Language switched to English');
              }}
              className={`px-2 py-1 rounded transition-colors cursor-pointer ${
                lang === 'EN' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              EN
            </button>
            <button
              role="radio"
              aria-checked={lang === 'MIZO'}
              onClick={() => {
                setLang('MIZO');
                toast.success('Tawng thlan: Mizo');
              }}
              className={`px-2 py-1 rounded transition-colors cursor-pointer ${
                lang === 'MIZO' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              MIZO
            </button>
          </div>

          <button
            onClick={() => openAuthModal('sign-in')}
            className="hidden sm:inline-flex px-3 py-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
          >
            Log In
          </button>

          <button
            onClick={() => openAuthModal('sign-up')}
            className="px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs sm:text-sm transition-transform duration-150 active:scale-[0.98] cursor-pointer shadow-xs"
          >
            Sign Up
          </button>

          {/* Mobile Hamburger Toggle */}
          <button
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="lg:hidden p-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 cursor-pointer"
            aria-label="Toggle mobile navigation"
          >
            {isMobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      <AnimatePresence>
        {isMobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="lg:hidden pt-3 pb-2 border-t border-slate-100 mt-3 text-sm font-medium text-slate-700 space-y-1"
          >
            <button
              onClick={() => {
                window.location.hash = 'games';
                setIsMobileMenuOpen(false);
              }}
              className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50"
            >
              Interactive Games
            </button>
            <button
              onClick={() => {
                window.location.hash = 'courses';
                setIsMobileMenuOpen(false);
              }}
              className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50"
            >
              Courses
            </button>
            <button
              onClick={() => {
                scrollToSection('learning-experience');
                setIsMobileMenuOpen(false);
              }}
              className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50"
            >
              {t.nav.theExperience}
            </button>
            <button
              onClick={() => {
                onNavigateLegal('about');
                setIsMobileMenuOpen(false);
              }}
              className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50"
            >
              {t.nav.about}
            </button>
            <button
              onClick={() => {
                openAuthModal('sign-in');
                setIsMobileMenuOpen(false);
              }}
              className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 text-emerald-700 font-semibold"
            >
              Log In
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </nav>
  );
};
