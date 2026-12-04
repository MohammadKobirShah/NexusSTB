import React, { useEffect, useRef, useState } from 'react';
import { ShieldAlert, Lock, Eye, EyeOff, X } from 'lucide-react';
import type { PortalConfig } from '../types';

interface ParentalUnlockModalProps {
  open: boolean;
  activePortal: PortalConfig | null;
  blockedCount: number;
  onClose: () => void;
  onSubmitPassword: (password: string) => Promise<void>;
}

export const ParentalUnlockModal: React.FC<ParentalUnlockModalProps> = ({
  open,
  activePortal,
  blockedCount,
  onClose,
  onSubmitPassword,
}) => {
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setPassword('');
      setError(null);
      setSubmitting(false);
      window.setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  if (!open) return null;

  const isStalker = activePortal?.type === 'stalker';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError('Please enter the Parental Control password.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmitPassword(password.trim());
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Incorrect Parental Control password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="nexus-modal-backdrop fixed inset-0 z-[70] bg-[#030611]/80 backdrop-blur-xl flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="nexus-modal-pop w-full max-w-md rounded-3xl nexus-glass border border-white/14 p-6 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/35 text-amber-400 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">
                Parental Control Required
              </h3>
              <p className="text-xs text-slate-400">
                {blockedCount > 0
                  ? `${blockedCount.toLocaleString()} adult (18+) channels are currently blocked`
                  : '18+ Adult Filter is active and protecting Live TV & M3U'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 text-xs text-slate-300 leading-relaxed">
          {isStalker ? (
            <>
              To turn <strong>OFF</strong> the Adult Filter, enter the{' '}
              <strong className="text-sky-300">
                Original Parental Control Password
              </strong>{' '}
              of your Stalker Portal account{' '}
              <span className="text-slate-400">
                ({activePortal?.name})
              </span>
              .
            </>
          ) : (
            <>
              To turn <strong>OFF</strong> the Adult Filter, enter your{' '}
              <strong className="text-sky-300">Account Password</strong>.
            </>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              {isStalker
                ? 'Original Parental Control Password / PIN'
                : 'Account Password'}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={inputRef}
                type={showPass ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isStalker ? 'Enter Portal Parental PIN / Password' : 'Enter Password'}
                autoComplete="off"
                className="w-full bg-slate-950 border border-slate-700 focus:border-sky-500 rounded-xl py-2.5 pl-10 pr-10 text-sm text-white placeholder:text-slate-500 outline-none font-mono"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs font-semibold text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              Keep Filter ON
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-lg cursor-pointer transition disabled:opacity-50"
            >
              {submitting ? 'Verifying...' : 'Unlock & Turn Filter OFF'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
