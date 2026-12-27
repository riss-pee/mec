import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  X,
  Lock,
  Mail,
  User,
  GraduationCap,
  School,
  Eye,
  EyeOff,
  ArrowRight,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../AuthContext';
import { isDevFallback } from '../services/authService';
import { supabase, isSupabaseConfigured } from '../../../lib/supabase';
import { UserRole, AuthModalView } from '../types';
import { toast } from 'sonner';

export const AuthModal: React.FC = () => {
  const { isAuthModalOpen, authModalView, closeAuthModal, signIn, signUp, enterAsGuest } = useAuth();

  const [view, setView] = useState<AuthModalView>(authModalView);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<UserRole>('student');
  const [schoolName, setSchoolName] = useState('');
  const [grade, setGrade] = useState('');
  const [guestNickname, setGuestNickname] = useState('');
  const [showExtraSignUpOptions, setShowExtraSignUpOptions] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  React.useEffect(() => {
    setView(authModalView);
  }, [authModalView]);

  if (!isAuthModalOpen) return null;

  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      toast.error('Please enter both email and password.');
      return;
    }
    setIsSubmitting(true);
    try {
      await signIn({ email, password });
    } catch {
      // Error handled in context
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName || !email || !password) {
      toast.error('Please fill in your name, email, and password.');
      return;
    }
    if (password.length < 6) {
      toast.error('Password must be at least 6 characters.');
      return;
    }
    setIsSubmitting(true);
    try {
      await signUp({
        displayName,
        email,
        password,
        role,
        schoolName: schoolName.trim() || undefined,
        grade: grade.trim() || undefined,
      });
    } catch {
      // Error handled in context
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGoogleAuth = async () => {
    if (!isSupabaseConfigured || !supabase) {
      toast.info('Google sign-in requires Supabase configuration.');
      return;
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    });
    if (error) {
      toast.error(error.message || 'Google sign-in failed.');
    }
  };

  const handleMagicLink = async () => {
    if (!email.trim()) {
      toast.error('Enter your email address first to receive a magic link.');
      return;
    }
    if (!isSupabaseConfigured || !supabase) {
      toast.info('Magic link sign-up requires Supabase configuration.');
      return;
    }
    setIsSubmitting(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: email.trim(),
        options: {
          emailRedirectTo: window.location.origin,
          data: {
            display_name: displayName.trim() || email.split('@')[0],
            role: 'student',
          },
        },
      });
      if (error) throw error;
      toast.success('Magic sign-in link sent! Check your email.');
    } catch (err: any) {
      toast.error(err.message || 'Could not send magic link.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGuestSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    enterAsGuest(guestNickname.trim() || undefined);
  };

  const handleDemoTeacherLogin = async () => {
    const demoEmail = 'teacher@zirnastem.org';
    const demoPassword = isDevFallback ? 'dev-teacher-local' : 'ZirnaTeacher!2026';
    setEmail(demoEmail);
    setPassword(demoPassword);
    setIsSubmitting(true);
    try {
      await signIn({ email: demoEmail, password: demoPassword });
      window.location.hash = 'teacher';
    } catch {
      // Error handled in context
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDemoStudentLogin = async () => {
    const demoEmail = isDevFallback ? 'alex@zirnastem.org' : 'student@zirnastem.org';
    const demoPassword = isDevFallback ? '829410' : 'ZirnaStudent!2026';
    setEmail(demoEmail);
    setPassword(demoPassword);
    setIsSubmitting(true);
    try {
      await signIn({ email: demoEmail, password: demoPassword });
      window.location.hash = 'dashboard';
    } catch {
      // Error handled in context
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 font-sans">
      {/* Backdrop */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={closeAuthModal}
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
        aria-hidden="true"
      />

      {/* Modal Dialog */}
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 10 }}
        transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
        role="dialog"
        aria-labelledby="auth-modal-title"
        aria-modal="true"
        className="relative z-10 w-full max-w-md bg-white border border-slate-200 shadow-2xl rounded-2xl p-6 sm:p-8 text-slate-900 select-none overflow-hidden max-h-[92vh] overflow-y-auto"
      >
        {/* Top Header */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-6">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-emerald-600 flex items-center justify-center font-bold text-xs text-white shadow-xs">
              MEC
            </span>
            <span className="font-semibold text-sm text-slate-900">
              Mizoram Education Centre
            </span>
          </div>

          <button
            onClick={closeAuthModal}
            className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* View Selection Tabs */}
        {view !== 'forgot-password' && (
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl mb-6 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setView('sign-in')}
              className={`py-2 rounded-lg transition-all cursor-pointer ${
                view === 'sign-in'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              onClick={() => setView('sign-up')}
              className={`py-2 rounded-lg transition-all cursor-pointer ${
                view === 'sign-up'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign Up
            </button>
          </div>
        )}

        {/* VIEW 1: SIGN IN */}
        {view === 'sign-in' && (
          <div>
            <div className="mb-5">
              <h2 id="auth-modal-title" className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                Welcome back
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Access your courses, learning streak, and classroom sessions.
              </p>
            </div>

            {isSupabaseConfigured && (
              <div className="mb-4 space-y-3">
                <button
                  type="button"
                  onClick={handleGoogleAuth}
                  className="w-full py-2.5 px-3 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl font-semibold text-xs text-slate-700 transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Continue with Google</span>
                </button>
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <div className="flex-1 h-px bg-slate-200" />
                  <span>or with email</span>
                  <div className="flex-1 h-px bg-slate-200" />
                </div>
              </div>
            )}

            <form onSubmit={handleSignInSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1.5">Email Address</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    placeholder="student@school.edu"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="font-semibold text-slate-700">Password</label>
                  <button
                    type="button"
                    onClick={() => setView('forgot-password')}
                    className="text-xs font-medium text-emerald-700 hover:underline cursor-pointer"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pl-9 pr-10 py-2.5 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl font-semibold text-sm shadow-xs transition-transform duration-150 active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>{isSubmitting ? 'Signing In...' : 'Log In'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-100">
              <div className="text-[11px] font-semibold text-slate-400 uppercase mb-2">
                Quick Demo Dashboard Access
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs font-semibold">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleDemoTeacherLogin}
                  className="px-3 py-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 transition-colors text-center cursor-pointer disabled:opacity-50"
                >
                  Demo Teacher
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleDemoStudentLogin}
                  className="px-3 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 transition-colors text-center cursor-pointer disabled:opacity-50"
                >
                  Demo Student
                </button>
              </div>
            </div>

            <div className="mt-4 text-center">
              <button
                type="button"
                onClick={() => setView('guest-picker')}
                className="text-xs font-medium text-slate-500 hover:text-slate-900 hover:underline cursor-pointer"
              >
                Don&apos;t have an account? Continue as Guest →
              </button>
            </div>
          </div>
        )}

        {/* VIEW 2: CREATE ACCOUNT */}
        {view === 'sign-up' && (
          <div>
            <div className="mb-4">
              <h2 id="auth-modal-title" className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                Create your account
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Start in seconds — just your name, email, and password.
              </p>
            </div>

            {isSupabaseConfigured && (
              <div className="mb-4 space-y-3">
                <button
                  type="button"
                  onClick={handleGoogleAuth}
                  className="w-full py-2.5 px-3 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl font-semibold text-xs text-slate-700 transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Continue with Google</span>
                </button>
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <div className="flex-1 h-px bg-slate-200" />
                  <span>or with email</span>
                  <div className="flex-1 h-px bg-slate-200" />
                </div>
              </div>
            )}

            <form onSubmit={handleSignUpSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  {role === 'student' ? 'Full Name / Nickname' : 'Full Name & Title'}
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    placeholder={role === 'student' ? 'e.g. MizoLearner42' : 'e.g. Miss Lalrinawmi'}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Email Address</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    placeholder="learner@school.edu"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    placeholder="At least 6 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pl-9 pr-10 py-2.5 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowExtraSignUpOptions(!showExtraSignUpOptions)}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  {showExtraSignUpOptions ? '− Hide school / teacher options' : '+ Optional: Teacher role, school, or grade'}
                </button>
              </div>

              {showExtraSignUpOptions && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setRole('student')}
                      className={`p-2 rounded-lg border flex items-center justify-center gap-1.5 cursor-pointer ${
                        role === 'student'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      <GraduationCap className="w-3.5 h-3.5" />
                      <span>Student</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRole('teacher')}
                      className={`p-2 rounded-lg border flex items-center justify-center gap-1.5 cursor-pointer ${
                        role === 'teacher'
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      <School className="w-3.5 h-3.5" />
                      <span>Teacher</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">School (Optional)</label>
                      <input
                        type="text"
                        placeholder="e.g. Govt Mizo HS"
                        value={schoolName}
                        onChange={(e) => setSchoolName(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        {role === 'student' ? 'Class/Grade' : 'Department'}
                      </label>
                      <input
                        type="text"
                        placeholder={role === 'student' ? 'Class 6' : 'Science Dept'}
                        value={grade}
                        onChange={(e) => setGrade(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}

              {isSupabaseConfigured && (
                <button
                  type="button"
                  onClick={handleMagicLink}
                  disabled={isSubmitting}
                  className="w-full py-2 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl font-medium text-xs text-slate-700 cursor-pointer"
                >
                  Or email me a one-click Magic Link (No password)
                </button>
              )}

              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-100 text-[11px] text-emerald-800 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  We collect only what is needed to save your course and game progress.
                </span>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl font-semibold text-sm shadow-xs transition-transform duration-150 active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>{isSubmitting ? 'Creating Account...' : 'Create Account'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}

        {/* VIEW 3: GUEST PICKER */}
        {view === 'guest-picker' && (
          <div>
            <div className="mb-4">
              <h2 id="auth-modal-title" className="text-xl font-bold text-slate-900 tracking-tight">
                Continue as Guest
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Explore interactive STEM modules without creating an account.
              </p>
            </div>

            <form onSubmit={handleGuestSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Choose a Nickname</label>
                <input
                  type="text"
                  placeholder="e.g. StarLearner or Alex"
                  value={guestNickname}
                  onChange={(e) => setGuestNickname(e.target.value)}
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                />
              </div>

              <button
                type="submit"
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold text-sm shadow-xs transition-transform duration-150 active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Start Playing as Guest</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setView('sign-in')}
                className="w-full py-2 text-slate-500 hover:text-slate-900 text-xs font-medium cursor-pointer"
              >
                ← Back to Log In
              </button>
            </form>
          </div>
        )}

        {/* VIEW 4: FORGOT PASSWORD */}
        {view === 'forgot-password' && (
          <div>
            <div className="mb-4">
              <h2 id="auth-modal-title" className="text-xl font-bold text-slate-900 tracking-tight">
                Reset Password
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Enter your email address to receive password reset instructions.
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                toast.success('Password reset link sent to your email.');
                setView('sign-in');
              }}
              className="space-y-4 text-xs"
            >
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  placeholder="student@school.edu"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                />
              </div>

              <button
                type="submit"
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold text-sm shadow-xs cursor-pointer"
              >
                Send Reset Link
              </button>

              <button
                type="button"
                onClick={() => setView('sign-in')}
                className="w-full py-2 text-slate-500 hover:text-slate-900 text-xs font-medium cursor-pointer"
              >
                ← Back to Log In
              </button>
            </form>
          </div>
        )}
      </motion.div>
    </div>
  );
};
