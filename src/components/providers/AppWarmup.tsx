'use client';

import { reelsApi, type ReelsFeedResponse } from '@/lib/api/reels';
import { useAuth } from '@/lib/auth/useAuth';
import { queryKeys } from '@/lib/queryKeys';
import { refreshSafetySensitiveQueries } from '@/lib/safety/clientCleanup';
import { initializeSocket, SAFETY_STATE_CHANGED_EVENT } from '@/lib/socket';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

export function AppWarmup() {
  const { user, loading } = useAuth();
  const queryClient = useQueryClient();
  const warmedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    const handleSafetyStateChanged = () => {
      void refreshSafetySensitiveQueries(queryClient, user.id);
    };
    window.addEventListener(SAFETY_STATE_CHANGED_EVENT, handleSafetyStateChanged);
    return () => window.removeEventListener(SAFETY_STATE_CHANGED_EVENT, handleSafetyStateChanged);
  }, [queryClient, user?.id]);

  useEffect(() => {
    if (loading || !user?.id || warmedUserIdRef.current === user.id) return;

    warmedUserIdRef.current = user.id;
    initializeSocket();

    // Warm only the reel list and first thumbnails, after the current page is done.
    // Videos are left to the reels page: preloading them here cost every visitor
    // several megabytes whether or not they opened Reels.
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) {
      return;
    }

    let cancelled = false;
    const reelsKey = queryKeys.reelsFeed('foryou');

    const warm = () => {
      void queryClient
        .prefetchInfiniteQuery({
          queryKey: reelsKey,
          queryFn: async ({ pageParam }) =>
            (await reelsApi.getFeed({
              cursor: pageParam as string | undefined,
              limit: 6,
              mode: 'foryou',
            })) as unknown as ReelsFeedResponse,
          initialPageParam: undefined as string | undefined,
          getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
          staleTime: 5 * 60 * 1000,
          pages: 1,
        })
        .then(() => {
          if (cancelled) return;
          const cached = queryClient.getQueryData<InfiniteData<ReelsFeedResponse>>(reelsKey);
          cached?.pages[0]?.reels.slice(0, 3).forEach((reel) => {
            if (reel.thumbnailUrl) new Image().src = reel.thumbnailUrl;
          });
        })
        .catch(() => {
          // Reels still retain their page-level retry state if background warm-up fails.
        });
    };
    const timer = window.setTimeout(warm, 4_000);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      warmedUserIdRef.current = null;
    };
  }, [loading, queryClient, user?.id]);

  return null;
}
