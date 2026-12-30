'use client';

import {
  syncChat,
  type ChatSyncResponse,
  type ConversationsResponse,
  type Message,
} from '@/lib/api/chat';
import { useAuth } from '@/lib/auth/useAuth';
import {
  readCachedConversations,
  writeCachedConversation,
  writeCachedConversations,
} from '@/lib/chat/browserCache';
import { appendMessageToConversationCache } from '@/lib/chat/messageCache';
import { drainChatOutbox } from '@/lib/chat/outbox';
import { queryKeys } from '@/lib/queryKeys';
import { removeUnavailableConversations } from '@/lib/safety/clientCleanup';
import { initializeSocket, isChatSocketReady } from '@/lib/socket';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';

export const CHAT_SYNC_EVENT = 'vormex:chat-sync';

function syncCursorKey(userId: string): string {
  return `vormex:chat:sync-cursor:${encodeURIComponent(userId)}`;
}

function conversationSortTime(value?: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export default function ChatOutboxCoordinator() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const syncRunningRef = useRef(false);
  const syncAgainRef = useRef(false);

  const applySyncResponse = useCallback(
    (response: ChatSyncResponse) => {
      if (!user?.id) return;

      const unavailableIds = new Set(response.unavailableConversationIds ?? []);
      if (unavailableIds.size > 0) {
        void removeUnavailableConversations({
          queryClient,
          ownerId: user.id,
          conversationIds: Array.from(unavailableIds),
        });
      }

      const changedMessages = [...response.messages, ...response.statusChanges].filter(
        (message) => !unavailableIds.has(message.conversationId)
      );
      changedMessages.forEach((message) => {
        appendMessageToConversationCache(queryClient, user.id, message.conversationId, message);
      });

      if (response.conversations.length > 0) {
        const conversationsQueryKey = queryKeys.chatConversations(user.id);
        const cachedResponse = queryClient.getQueryData<ConversationsResponse>(
          conversationsQueryKey
        ) ??
          readCachedConversations(user.id)?.value ?? { conversations: [], hasMore: false };
        const conversationMap = new Map(
          cachedResponse.conversations
            .filter((conversation) => !unavailableIds.has(conversation.id))
            .map((conversation) => [conversation.id, conversation])
        );
        response.conversations.forEach((conversation) => {
          conversationMap.set(conversation.id, conversation);
          queryClient.setQueryData(
            queryKeys.chatConversation(user.id, conversation.id),
            conversation
          );
          writeCachedConversation(user.id, conversation);
        });
        const nextResponse: ConversationsResponse = {
          ...cachedResponse,
          conversations: Array.from(conversationMap.values()).sort(
            (left, right) =>
              conversationSortTime(right.lastMessageAt ?? right.updatedAt) -
              conversationSortTime(left.lastMessageAt ?? left.updatedAt)
          ),
        };
        queryClient.setQueryData(conversationsQueryKey, nextResponse);
        writeCachedConversations(user.id, nextResponse);
      }

      window.dispatchEvent(
        new CustomEvent<ChatSyncResponse>(CHAT_SYNC_EVENT, { detail: response })
      );
    },
    [queryClient, user]
  );

  const runDeltaSync = useCallback(async () => {
    if (!user?.id) return;
    if (syncRunningRef.current) {
      // A reconnect during a running sync may have newer messages: go round again.
      syncAgainRef.current = true;
      return;
    }
    syncRunningRef.current = true;
    try {
      let cursor = sessionStorage.getItem(syncCursorKey(user.id)) || undefined;
      let hasMore = false;
      do {
        syncAgainRef.current = false;
        const response = await syncChat(cursor);
        applySyncResponse(response);
        cursor = response.cursor;
        sessionStorage.setItem(syncCursorKey(user.id), response.cursor);
        hasMore = response.hasMore;
      } while (hasMore || syncAgainRef.current);
    } catch (error) {
      console.error('Chat delta sync failed:', error);
    } finally {
      syncRunningRef.current = false;
    }
  }, [applySyncResponse, user]);

  useEffect(() => {
    if (!user?.id) return;

    const socket = initializeSocket();
    const recover = () => {
      void drainChatOutbox(user.id).catch((error) => {
        console.error('Could not drain chat outbox:', error);
      });
      void runDeltaSync();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') recover();
    };

    recover();
    socket.on('socket:authenticated', recover);
    window.addEventListener('online', recover);
    window.addEventListener('pageshow', recover);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Reconcile while realtime is unavailable (mobile suspension, a blocked
    // WebSocket, or reconnecting). Healthy sockets still deliver immediately.
    const recoveryTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !isChatSocketReady()) {
        void runDeltaSync();
      }
    }, 5_000);

    return () => {
      window.clearInterval(recoveryTimer);
      socket.off('socket:authenticated', recover);
      window.removeEventListener('online', recover);
      window.removeEventListener('pageshow', recover);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [runDeltaSync, user?.id]);

  useEffect(() => {
    if (!user?.id) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void import('@/lib/firebase').then(({ onForegroundMessage }) => {
      if (disposed) return;
      unsubscribe = onForegroundMessage((payload) => {
        const data = payload?.data as Record<string, string> | undefined;
        if (data?.type !== 'new_message' || !data.conversationId || !data.messageId) return;
        const senderId = data.user_id || '';
        const createdAt = data.messageCreatedAt || new Date().toISOString();
        const message: Message = {
          id: data.messageId,
          clientMessageId: data.clientMessageId || undefined,
          conversationId: data.conversationId,
          senderId,
          receiverId: user.id,
          content: data.messageContent || payload?.notification?.body || '',
          contentType: data.contentType || 'text',
          mediaUrl: data.mediaUrl || undefined,
          mediaType: data.mediaType || undefined,
          fileName: data.fileName || undefined,
          fileSize: data.fileSize ? Number.parseInt(data.fileSize, 10) : undefined,
          status: 'SENT',
          isDeleted: false,
          sender: {
            id: senderId,
            username: '',
            name: data.senderName || payload?.notification?.title || '',
            profileImage: data.senderImage || null,
            isOnline: false,
            lastActiveAt: null,
          },
          reactions: [],
          createdAt,
          updatedAt: data.messageUpdatedAt || createdAt,
        };
        applySyncResponse({
          messages: [message],
          statusChanges: [],
          conversations: [],
          cursor: sessionStorage.getItem(syncCursorKey(user.id)) || '',
          hasMore: false,
        });
      }) ?? undefined;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [applySyncResponse, user?.id]);

  return null;
}
