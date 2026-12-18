import React from 'react';
import { ShieldAlert, Lock, ArrowLeft, LogIn } from 'lucide-react';
import { useAuth } from '../AuthContext';
import { UserRole } from '../types';

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles?: UserRole[];
  onBackToHub: () => void;
  onRequireAuth?: () => void;
  unauthenticatedFallback?: React.ReactNode;
  unauthorizedFallback?: React.ReactNode;
  resourceName?: string;
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  allowedRoles,
  onBackToHub,
  onRequireAuth,
  unauthenticatedFallback,
  unauthorizedFallback,
  resourceName = 'this workspace',
}) => {
  const { user, isLoading, isAuthenticated, openAuthModal } = useAuth();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-black border-t-[#FFD166] rounded-full animate-spin" />
          <div className="text-xs font-mono font-bold text-black">Verifying session...</div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    if (unauthenticatedFallback) {
      return <>{unauthenticatedFallback}</>;
    }

    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border-2 border-black shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] rounded-xl p-6 text-center">
          <div className="w-12 h-12 mx-auto mb-4 bg-[#FFD166] border-2 border-black rounded-lg flex items-center justify-center">
            <Lock className="w-6 h-6 text-black" />
          </div>
          <h2 className="text-xl font-black text-black mb-2">Sign In Required</h2>
          <p className="text-sm text-slate-600 mb-6">
            You must be signed in with an active account to access {resourceName}.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => (onRequireAuth ? onRequireAuth() : openAuthModal('sign-in'))}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#FFD166] hover:bg-[#ffc642] text-black font-bold text-sm border-2 border-black rounded-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] active:translate-y-0.5 transition-all cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              Sign In
            </button>
            <button
              type="button"
              onClick={onBackToHub}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-slate-100 text-black font-bold text-sm border-2 border-black rounded-lg transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Hub
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    if (unauthorizedFallback) {
      return <>{unauthorizedFallback}</>;
    }

    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border-2 border-black shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] rounded-xl p-6 text-center">
          <div className="w-12 h-12 mx-auto mb-4 bg-rose-100 border-2 border-black rounded-lg flex items-center justify-center">
            <ShieldAlert className="w-6 h-6 text-rose-600" />
          </div>
          <h2 className="text-xl font-black text-black mb-2">Access Restricted</h2>
          <p className="text-sm text-slate-600 mb-6">
            Your current role (<span className="font-mono font-bold">{user.role}</span>) does not have permission to view {resourceName}.
          </p>
          <button
            type="button"
            onClick={onBackToHub}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-slate-100 text-black font-bold text-sm border-2 border-black rounded-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] transition-all cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Hub
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};
