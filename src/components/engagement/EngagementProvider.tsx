'use client';

import {
  invalidateGamificationQueries,
  useGamificationRealtimeSync,
} from '@/hooks/useLiveGamification';
import { recordLogin } from '@/lib/api/engagement';
import { useAuth } from '@/lib/auth/useAuth';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import ExitMessage from './ExitMessage';

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeValue(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the login is then recorded on the next load too.
  }
}

/**
 * EngagementProvider - Wraps the app to handle:
 * 1. Login streak tracking (Habit Loop cue)
 * 2. Exit message display (Peak-End Rule)
 *
 * Place inside AuthProvider in layout.tsx
 */
export default function EngagementProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const loginRecorded = useRef(false);

  useGamificationRealtimeSync();

  // Record login for streak tracking
  useEffect(() => {
    if (user && !loginRecorded.current) {
      loginRecorded.current = true;
      // The server counts one login per UTC day, so later page loads that day
      // would only repeat the work and refetch every streak query.
      const key = `vormex:login-recorded:${user.id}`;
      const today = new Date().toISOString().slice(0, 10);
      if (readStored(key) === today) return;
      recordLogin()
        .then(() => {
          storeValue(key, today);
          return invalidateGamificationQueries(queryClient);
        })
        .catch(console.error);
    }
  }, [queryClient, user]);

  return (
    <>
      {children}
      {/* Peak-End Rule: Show positive message when user exits */}
      {user && <ExitMessage />}
    </>
  );
}
