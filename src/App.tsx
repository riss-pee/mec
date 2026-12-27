import React, { useState, useEffect, Suspense, lazy } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Hub } from './Hub';
import { NavigationDock } from './components/NavigationDock';
import { ModuleWrapper } from './components/ModuleWrapper';
import { CommandPalette } from './components/CommandPalette';
import { MODULES_REGISTRY } from './data/modulesRegistry';
import { LegalViewId } from './types/legal';

// Legal & Governance Views (Lazy loaded to minimize initial Hub bundle)
const PrivacyPolicyView = lazy(() => import('./components/legal/PrivacyPolicyView').then((m) => ({ default: m.PrivacyPolicyView })));
const TermsOfServiceView = lazy(() => import('./components/legal/TermsOfServiceView').then((m) => ({ default: m.TermsOfServiceView })));
const RefundPolicyView = lazy(() => import('./components/legal/RefundPolicyView').then((m) => ({ default: m.RefundPolicyView })));
const CookiePolicyView = lazy(() => import('./components/legal/CookiePolicyView').then((m) => ({ default: m.CookiePolicyView })));
const AccessibilityStatementView = lazy(() => import('./components/legal/AccessibilityStatementView').then((m) => ({ default: m.AccessibilityStatementView })));
const AboutView = lazy(() => import('./components/legal/AboutView').then((m) => ({ default: m.AboutView })));
const ContactView = lazy(() => import('./components/legal/ContactView').then((m) => ({ default: m.ContactView })));
const DataDeletionView = lazy(() => import('./components/legal/DataDeletionView').then((m) => ({ default: m.DataDeletionView })));
import { CookieConsentBanner } from './components/legal/CookieConsentBanner';
import { StoragePreferencesModal } from './components/legal/StoragePreferencesModal';

// Auth & Dashboard & Classroom Views
import { useAuth } from './features/auth/AuthContext';
import { AuthModal } from './features/auth/components/AuthModal';
import { ProtectedRoute } from './features/auth/components/ProtectedRoute';
import { IframeGamePlayer } from './components/IframeGamePlayer';
const CourseLibraryView = lazy(() => import('./features/courses/components/CourseLibraryView').then((m) => ({ default: m.CourseLibraryView })));
const GamesLibraryView = lazy(() => import('./features/games/components/GamesLibraryView').then((m) => ({ default: m.GamesLibraryView })));
const AuthPageView = lazy(() => import('./features/auth/components/AuthPageView').then((m) => ({ default: m.AuthPageView })));
import { ProfileCustomizationModal } from './features/auth/components/ProfileCustomizationModal';
import { GuestLimitModal } from './features/guest/components/GuestLimitModal';
import {
  getGuestChallengesTodayCount,
  getGuestChallengeLimit,
  isGuestLimitReached,
} from './features/guest/guestAccessService';
const StudentDashboard = lazy(() => import('./features/dashboard/components/StudentDashboard').then((m) => ({ default: m.StudentDashboard })));
const TeacherDashboard = lazy(() => import('./features/dashboard/components/TeacherDashboard').then((m) => ({ default: m.TeacherDashboard })));
const ClassroomArenaView = lazy(() => import('./features/classroom/components/ClassroomArenaView').then((m) => ({ default: m.ClassroomArenaView })));
const AdminLoginView = lazy(() => import('./features/admin/components/AdminLoginView').then((m) => ({ default: m.AdminLoginView })));
const AdminDashboardLayout = lazy(() => import('./features/admin/components/AdminDashboardLayout').then((m) => ({ default: m.AdminDashboardLayout })));
import { toast } from 'sonner';

// Lazy load each module for optimal performance
const FractionZirnaApp = lazy(() => import('./modules/fraction-zirna/App'));
const FractionGridApp = lazy(() => import('./modules/fraction-grid/App'));
const SymmetryApp = lazy(() => import('./modules/symmetry-match/App'));
const AbacusApp = lazy(() => import('./modules/abacus-math/App'));
const CoordinateDefenseApp = lazy(() => import('./modules/coordinate-defense/App'));
const OpticsLabApp = lazy(() => import('./modules/optics-lab/App'));
const NumberLineCruiserApp = lazy(() => import('./modules/number-line-cruiser/App'));

const MODULE_COMPONENTS: Record<string, React.LazyExoticComponent<React.ComponentType<Record<string, never>>>> = {
  'fraction-zirna': FractionZirnaApp,
  'fraction-grid': FractionGridApp,
  'symmetry-match': SymmetryApp,
  'abacus-math': AbacusApp,
  'coordinate-defense': CoordinateDefenseApp,
  'optics-lab': OpticsLabApp,
  'number-line-cruiser': NumberLineCruiserApp,
};

const LEGAL_ROUTES: Record<string, LegalViewId> = {
  privacy: 'privacy',
  terms: 'terms',
  refund: 'refund',
  cookies: 'cookies',
  accessibility: 'accessibility',
  about: 'about',
  contact: 'contact',
  'data-deletion': 'data-deletion',
};

type SpecialView = 'dashboard' | 'classroom' | 'teacher' | 'courses' | 'games' | 'admin' | 'admin/login' | 'admin/dashboard' | 'auth' | null;

export default function App() {
  const {
    user,
    isAuthenticated,
    isTeacher,
    isAdmin,
    openAuthModal,
    isProfileModalOpen,
    setIsProfileModalOpen,
    isFirstLoginModalOpen,
    setIsFirstLoginModalOpen,
  } = useAuth();

  const getInitialRoute = (): {
    moduleId: string | null;
    legalId: LegalViewId | null;
    specialView: SpecialView;
  } => {
    const pathname = window.location.pathname.replace(/\/+$/, '').toLowerCase();
    const rawHash = window.location.hash.replace('#', '').trim();
    if (pathname === '/admin' || pathname === '/admin/login') {
      return { moduleId: null, legalId: null, specialView: 'admin/login' };
    }
    if (pathname === '/admin/dashboard') {
      return { moduleId: null, legalId: null, specialView: 'admin/dashboard' };
    }
    if (rawHash === 'auth' || rawHash === 'login' || rawHash === 'signin') {
      return { moduleId: null, legalId: null, specialView: 'auth' };
    }
    if (rawHash === 'admin/login' || rawHash === 'admin-login') {
      return { moduleId: null, legalId: null, specialView: 'admin/login' };
    }
    if (rawHash === 'admin' || rawHash === 'admin/dashboard' || rawHash === 'admin-dashboard') {
      return { moduleId: null, legalId: null, specialView: 'admin/dashboard' };
    }
    if (rawHash === 'games' || rawHash.startsWith('games?')) {
      return { moduleId: null, legalId: null, specialView: 'games' as SpecialView };
    }
    if (rawHash === 'dashboard' || rawHash === 'classroom' || rawHash === 'teacher' || rawHash === 'courses') {
      return { moduleId: null, legalId: null, specialView: rawHash as SpecialView };
    }
    if (rawHash && LEGAL_ROUTES[rawHash]) {
      return { moduleId: null, legalId: LEGAL_ROUTES[rawHash], specialView: null };
    }
    if (rawHash && MODULES_REGISTRY.some((m) => m.id === rawHash)) {
      return { moduleId: rawHash, legalId: null, specialView: null };
    }
    return { moduleId: null, legalId: null, specialView: null };
  };

  const [embedModuleId] = useState<string | null>(() =>
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('embed')
      : null
  );

  const initial = getInitialRoute();
  const [activeModuleId, setActiveModuleId] = useState<string | null>(initial.moduleId);
  const [activeLegalView, setActiveLegalView] = useState<LegalViewId | null>(initial.legalId);
  const [activeSpecialView, setActiveSpecialView] = useState<SpecialView>(initial.specialView);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isPreferencesOpen, setIsPreferencesOpen] = useState(false);
  const [isGuestLimitModalOpen, setIsGuestLimitModalOpen] = useState(false);

  // Sync hash/path with active view (skip in standalone ?embed= iframe mode)
  useEffect(() => {
    if (embedModuleId) return;
    if (activeSpecialView === 'admin/login') {
      if (window.location.pathname !== '/admin') {
        window.history.replaceState('', document.title, '/admin');
      }
    } else if (activeSpecialView) {
      if (window.location.pathname !== '/') {
        window.history.replaceState('', document.title, '/#' + activeSpecialView);
      } else {
        window.location.hash = activeSpecialView;
      }
    } else if (activeLegalView) {
      if (window.location.pathname !== '/') {
        window.history.replaceState('', document.title, '/#' + activeLegalView);
      } else {
        window.location.hash = activeLegalView;
      }
    } else if (activeModuleId) {
      if (window.location.pathname !== '/') {
        window.history.replaceState('', document.title, '/#' + activeModuleId);
      } else {
        window.location.hash = activeModuleId;
      }
    } else {
      history.pushState('', document.title, '/' + window.location.search);
    }
  }, [activeModuleId, activeLegalView, activeSpecialView, embedModuleId]);

  // Listen for hash changes
  useEffect(() => {
    if (embedModuleId) return;
    const handleHashChange = () => {
      const hash = window.location.hash.replace('#', '').trim();
      if (hash === 'auth' || hash === 'login' || hash === 'signin') {
        setActiveSpecialView('auth');
        setActiveModuleId(null);
        setActiveLegalView(null);
      } else if (hash === 'admin/login' || hash === 'admin-login') {
        setActiveSpecialView('admin/login');
        setActiveModuleId(null);
        setActiveLegalView(null);
      } else if (hash === 'admin' || hash === 'admin/dashboard' || hash === 'admin-dashboard') {
        setActiveSpecialView('admin/dashboard');
        setActiveModuleId(null);
        setActiveLegalView(null);
      } else if (hash === 'games' || hash.startsWith('games?')) {
        setActiveSpecialView('games');
        setActiveModuleId(null);
        setActiveLegalView(null);
      } else if (hash === 'dashboard' || hash === 'classroom' || hash === 'teacher' || hash === 'courses') {
        setActiveSpecialView(hash as SpecialView);
        setActiveModuleId(null);
        setActiveLegalView(null);
      } else if (hash && LEGAL_ROUTES[hash]) {
        setActiveLegalView(LEGAL_ROUTES[hash]);
        setActiveSpecialView(null);
        setActiveModuleId(null);
      } else if (hash && MODULES_REGISTRY.some((m) => m.id === hash)) {
        setActiveModuleId(hash);
        setActiveLegalView(null);
        setActiveSpecialView(null);
      } else {
        setActiveModuleId(null);
        setActiveLegalView(null);
        setActiveSpecialView(null);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Listen for guest challenge limit triggers
  useEffect(() => {
    const handleGuestCheck = () => {
      if (!user && isGuestLimitReached()) {
        setIsGuestLimitModalOpen(true);
      }
    };
    window.addEventListener('zirna_guest_challenge_complete', handleGuestCheck);
    return () => window.removeEventListener('zirna_guest_challenge_complete', handleGuestCheck);
  }, [user]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
        return;
      }

      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
        return;
      }

      if (e.key === 'Escape') {
        if (isPreferencesOpen) {
          setIsPreferencesOpen(false);
          return;
        }
        if (activeSpecialView !== null) {
          setActiveSpecialView(null);
          toast.info('Returned to Hub Overview');
          return;
        }
        if (activeLegalView !== null) {
          setActiveLegalView(null);
          toast.info('Returned to Hub Overview');
          return;
        }
        if (activeModuleId !== null) {
          setActiveModuleId(null);
          setActiveSpecialView('games');
          toast.info('Returned to Featured STEM Modules & Games');
          return;
        }
      }

      if (!activeLegalView && activeSpecialView === 'games' && ['1', '2', '3', '4', '5', '6', '7'].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const found = MODULES_REGISTRY.find((m) => m.shortcut === e.key);
        if (found) {
          setActiveModuleId(found.id);
          setActiveLegalView(null);
          setActiveSpecialView(null);
          toast.success(`Launched ${found.title}`);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeModuleId, activeLegalView, activeSpecialView, isPreferencesOpen]);

  const handleNavigateLegal = (viewId: LegalViewId) => {
    setActiveLegalView(viewId);
    setActiveModuleId(null);
    setActiveSpecialView(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBackToHub = () => {
    setActiveLegalView(null);
    setActiveModuleId(null);
    setActiveSpecialView(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBackToGames = () => {
    setActiveLegalView(null);
    setActiveModuleId(null);
    setActiveSpecialView('games');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectModule = (id: string) => {
    setActiveModuleId(id);
    setActiveLegalView(null);
    setActiveSpecialView(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigateDashboard = () => {
    if (!isAuthenticated) {
      openAuthModal('sign-in');
      return;
    }
    setActiveSpecialView('dashboard');
    setActiveLegalView(null);
    setActiveModuleId(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigateClassroom = () => {
    setActiveSpecialView('classroom');
    setActiveLegalView(null);
    setActiveModuleId(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigateTeacher = () => {
    if (!isAuthenticated) {
      openAuthModal('sign-in');
      return;
    }
    if (!isTeacher && !isAdmin) {
      toast.error('Teacher privileges are required to access the teacher workspace.');
      return;
    }
    setActiveSpecialView('teacher');
    setActiveLegalView(null);
    setActiveModuleId(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const activeModule = MODULES_REGISTRY.find((m) => m.id === activeModuleId) || null;
  const ActiveComponent = activeModuleId ? MODULE_COMPONENTS[activeModuleId] : null;

  // Standalone iframe embed mode (?embed=<moduleId>)
  const EmbedComponent = embedModuleId ? MODULE_COMPONENTS[embedModuleId] : null;

  if (embedModuleId && EmbedComponent) {
    return (
      <div className="min-h-screen bg-[#F5F5F0] text-slate-900 flex flex-col font-sans">
        <Suspense
          fallback={
            <div className="flex items-center justify-center min-h-screen">
              <div className="w-8 h-8 border-3 border-black border-t-[#FFD166] rounded-full animate-spin" />
            </div>
          }
        >
          <EmbedComponent />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F5F0] text-slate-900 flex flex-col font-sans selection:bg-[#FFD166] selection:text-black">
      <Suspense
        fallback={
          <div className="flex items-center justify-center min-h-[60vh]">
            <div className="flex flex-col items-center gap-3">
              <div className="w-8 h-8 border-3 border-black border-t-[#FFD166] rounded-full animate-spin" />
              <div className="text-xs font-mono font-bold text-black">Loading workspace...</div>
            </div>
          </div>
        }
      >
        <AnimatePresence mode="wait">
        {/* Dedicated Split-Screen Authentication Experience (Part 6) */}
        {activeSpecialView === 'auth' ? (
          <motion.div
            key="auth-page-view"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="flex-1"
          >
            <AuthPageView
              onSuccess={handleBackToHub}
              onBackToHub={handleBackToHub}
            />
          </motion.div>
        ) : activeSpecialView === 'admin/login' ? (
          <motion.div
            key="admin-login-view"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="flex-1"
          >
            <AdminLoginView
              onSuccess={() => setActiveSpecialView('admin/dashboard')}
              onBackToHub={handleBackToHub}
            />
          </motion.div>
        ) : activeSpecialView === 'admin' || activeSpecialView === 'admin/dashboard' ? (
          <motion.div
            key="admin-dashboard-view"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="flex-1"
          >
            <ProtectedRoute
              allowedRoles={['admin']}
              onBackToHub={handleBackToHub}
              resourceName="the administrator console"
              unauthenticatedFallback={
                <AdminLoginView
                  onSuccess={() => setActiveSpecialView('admin/dashboard')}
                  onBackToHub={handleBackToHub}
                />
              }
              unauthorizedFallback={
                <AdminLoginView
                  onSuccess={() => setActiveSpecialView('admin/dashboard')}
                  onBackToHub={handleBackToHub}
                />
              }
            >
              <AdminDashboardLayout onBackToHub={handleBackToHub} />
            </ProtectedRoute>
          </motion.div>
        ) : activeSpecialView === 'dashboard' ? (
          <motion.div
            key="dashboard-view"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.15 }}
            className="flex-1"
          >
            <ProtectedRoute
              onBackToHub={handleBackToHub}
              onRequireAuth={() => setActiveSpecialView('auth')}
              resourceName="your learning dashboard"
            >
              {isTeacher ? (
                <TeacherDashboard
                  onSelectModule={handleSelectModule}
                  onNavigateClassroom={handleNavigateClassroom}
                  onBackToHub={handleBackToHub}
                />
              ) : (
                <StudentDashboard
                  onSelectModule={handleSelectModule}
                  onNavigateClassroom={handleNavigateClassroom}
                  onBackToHub={handleBackToHub}
                />
              )}
            </ProtectedRoute>
          </motion.div>
        ) : activeSpecialView === 'games' ? (
          <motion.div
            key="games-view"
            initial={{ opacity: 0, scale: 0.985, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.99, y: -8 }}
            transition={{ duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
            className="flex-1"
          >
            <GamesLibraryView
              initialCategory={
                (new URLSearchParams(window.location.hash.split('?')[1] || '').get('category') as
                  | 'all'
                  | 'fractions'
                  | 'geometry'
                  | 'arithmetic'
                  | 'physics') || 'all'
              }
              onSelectModule={handleSelectModule}
              onBackToHub={handleBackToHub}
            />
          </motion.div>
        ) : activeSpecialView === 'courses' ? (
          <motion.div
            key="courses-view"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.15 }}
            className="flex-1"
          >
            <CourseLibraryView
              onSelectModule={handleSelectModule}
              onBackToHub={handleBackToHub}
            />
          </motion.div>
        ) : activeSpecialView === 'classroom' ? (
          <motion.div
            key="classroom-view"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.15 }}
            className="flex-1"
          >
            <ClassroomArenaView
              onSelectModule={handleSelectModule}
              onNavigateTeacherDashboard={handleNavigateTeacher}
              onBackToHub={handleBackToHub}
            />
          </motion.div>
        ) : activeSpecialView === 'teacher' ? (
          <motion.div
            key="teacher-view"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.15 }}
            className="flex-1"
          >
            <ProtectedRoute
              allowedRoles={['teacher', 'admin']}
              onBackToHub={handleBackToHub}
              onRequireAuth={() => setActiveSpecialView('auth')}
              resourceName="the teacher workspace"
            >
              <TeacherDashboard
                onSelectModule={handleSelectModule}
                onNavigateClassroom={handleNavigateClassroom}
                onBackToHub={handleBackToHub}
              />
            </ProtectedRoute>
          </motion.div>
        ) : activeLegalView ? (
          /* State B: Legal & Compliance View Active */
          <motion.div
            key={activeLegalView}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.15 }}
            className="flex-1 flex flex-col"
          >
            {activeLegalView === 'privacy' && (
              <PrivacyPolicyView onNavigateLegal={handleNavigateLegal} onBackToHub={handleBackToHub} />
            )}
            {activeLegalView === 'terms' && (
              <TermsOfServiceView onNavigateLegal={handleNavigateLegal} onBackToHub={handleBackToHub} />
            )}
            {activeLegalView === 'refund' && (
              <RefundPolicyView onNavigateLegal={handleNavigateLegal} onBackToHub={handleBackToHub} />
            )}
            {activeLegalView === 'cookies' && (
              <CookiePolicyView
                onNavigateLegal={handleNavigateLegal}
                onBackToHub={handleBackToHub}
                onOpenPreferences={() => setIsPreferencesOpen(true)}
              />
            )}
            {activeLegalView === 'accessibility' && (
              <AccessibilityStatementView onNavigateLegal={handleNavigateLegal} onBackToHub={handleBackToHub} />
            )}
            {activeLegalView === 'about' && (
              <AboutView onNavigateLegal={handleNavigateLegal} onBackToHub={handleBackToHub} />
            )}
            {activeLegalView === 'contact' && (
              <ContactView onNavigateLegal={handleNavigateLegal} onBackToHub={handleBackToHub} />
            )}
            {activeLegalView === 'data-deletion' && (
              <DataDeletionView onNavigateLegal={handleNavigateLegal} onBackToHub={handleBackToHub} />
            )}
          </motion.div>
        ) : activeModuleId && activeModule && ActiveComponent ? (
          /* State C: Educational Module Active with Collaborative Overlay */
          <motion.div
            key={activeModuleId}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ type: 'spring', stiffness: 350, damping: 28 }}
            className="flex-1 flex flex-col"
          >
            <ModuleWrapper
              module={activeModule}
              onBackToHub={handleBackToGames}
              onSwitchModule={handleSelectModule}
              onNavigateLegal={handleNavigateLegal}
              onOpenStoragePreferences={() => setIsPreferencesOpen(true)}
            >
              <IframeGamePlayer
                key={activeModule.id}
                gameId={activeModule.id}
                title={activeModule.title}
                onOpenCourses={() => {
                  setActiveModuleId(null);
                  setActiveSpecialView('courses');
                }}
              />
            </ModuleWrapper>
          </motion.div>
        ) : (
          /* State D: Main Hub Overview */
          <motion.div
            key="hub"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ type: 'spring', stiffness: 350, damping: 28 }}
            className="flex-1"
          >
            <Hub
              onSelectModule={handleSelectModule}
              onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
              onNavigateLegal={handleNavigateLegal}
              onOpenStoragePreferences={() => setIsPreferencesOpen(true)}
              onNavigateDashboard={handleNavigateDashboard}
              onNavigateClassroom={handleNavigateClassroom}
              onNavigateTeacher={handleNavigateTeacher}
            />
          </motion.div>
        )}
        </AnimatePresence>
      </Suspense>

      {/* Floating Tactical Navigation Dock — shown on the separated Games screen & inside active games */}
      {!activeLegalView && (activeSpecialView === 'games' || activeModuleId !== null) && (
        <NavigationDock
          activeModule={activeModuleId}
          onSelectModule={(id) => (id ? handleSelectModule(id) : handleBackToGames())}
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        />
      )}

      {/* Command Palette Modal */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        onSelectModule={handleSelectModule}
      />

      {/* Authentication Modal */}
      <AuthModal />

      {/* Profile & Pixel Avatar Customization Modal */}
      <ProfileCustomizationModal
        isOpen={isProfileModalOpen || isFirstLoginModalOpen}
        onClose={() => {
          setIsProfileModalOpen(false);
          setIsFirstLoginModalOpen(false);
        }}
      />

      {/* Guest Exploration Limit Modal (Non-coercive reminder after daily limit) */}
      {isGuestLimitModalOpen && !user && (
        <GuestLimitModal
          completedCount={getGuestChallengesTodayCount()}
          limit={getGuestChallengeLimit()}
          onOpenSignIn={() => {
            setIsGuestLimitModalOpen(false);
            setActiveSpecialView('auth');
          }}
          onOpenSignUp={() => {
            setIsGuestLimitModalOpen(false);
            setActiveSpecialView('auth');
          }}
          onDismiss={() => setIsGuestLimitModalOpen(false)}
        />
      )}

      {/* Cookie / Browser Storage Consent Banner */}
      <CookieConsentBanner
        onOpenPreferences={() => setIsPreferencesOpen(true)}
        onNavigateLegal={handleNavigateLegal}
      />

      {/* Granular Storage Preferences Dialog */}
      <StoragePreferencesModal
        isOpen={isPreferencesOpen}
        onClose={() => setIsPreferencesOpen(false)}
        onNavigateLegal={handleNavigateLegal}
      />
    </div>
  );
}
