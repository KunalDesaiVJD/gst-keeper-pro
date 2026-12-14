import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { startLivePoll, LIVE_POLL } from '@/lib/livePoll';

export interface ChatMessage {
  id: string;
  sender_id: string;
  sender_name: string;
  sender_role: string;
  message: string;
  mentions: string[];
  created_at: string;
}

interface ProfileCache {
  [key: string]: { first_name: string; role: string };
}

const PAGE_SIZE = 30;

export const useChatMessages = () => {
  const { user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const profileCache = useRef<ProfileCache>({});
  const lastReadAt = useRef<string | null>(null);
  // Messages already taken in (realtime, the poll or a page load), by id: a
  // message is appended, counted and toasted once, whichever brings it.
  const seenIds = useRef<Set<string>>(new Set());
  // The newest created_at the poll has read; null until it first reads.
  const pollMark = useRef<string | null>(null);
  const isChatOpenRef = useRef(isChatOpen);
  isChatOpenRef.current = isChatOpen;

  // Resolve sender profile
  const resolveProfile = useCallback(async (senderId: string): Promise<{ first_name: string; role: string }> => {
    if (profileCache.current[senderId]) return profileCache.current[senderId];

    const { data: profile } = await supabase
      .from('profiles')
      .select('first_name')
      .eq('user_id', senderId)
      .maybeSingle();

    const { data: roleData } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_id', senderId)
      .maybeSingle();

    const result = {
      first_name: profile?.first_name || 'Unknown',
      role: roleData?.role || 'employee',
    };
    profileCache.current[senderId] = result;
    return result;
  }, []);

  // Enrich a raw message with profile data
  const enrichMessage = useCallback(async (raw: any): Promise<ChatMessage> => {
    const profile = await resolveProfile(raw.sender_id);
    return {
      id: raw.id,
      sender_id: raw.sender_id,
      sender_name: profile.first_name,
      sender_role: profile.role,
      message: raw.message,
      mentions: raw.mentions || [],
      created_at: raw.created_at,
    };
  }, [resolveProfile]);

  // Load messages
  const loadMessages = useCallback(async (before?: string) => {
    setIsLoading(true);
    try {
      let query = supabase
        .from('chat_messages')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE);

      if (before) {
        query = query.lt('created_at', before);
      }

      const { data, error } = await query;
      if (error) throw error;

      if (!data || data.length < PAGE_SIZE) setHasMore(false);

      const enriched = await Promise.all((data || []).map(enrichMessage));
      enriched.forEach((m) => seenIds.current.add(m.id));
      const sorted = enriched.reverse();

      if (before) {
        setMessages(prev => [...sorted, ...prev]);
      } else {
        setMessages(sorted);
      }
    } catch (err) {
      console.error('Error loading messages:', err);
    } finally {
      setIsLoading(false);
    }
  }, [enrichMessage]);

  // Load more (older messages)
  const loadMore = useCallback(() => {
    if (messages.length > 0 && hasMore && !isLoading) {
      loadMessages(messages[0].created_at);
    }
  }, [messages, hasMore, isLoading, loadMessages]);

  // Send message
  const sendMessage = useCallback(async (text: string, mentionIds: string[]) => {
    if (!user || !text.trim()) return;

    const { error } = await supabase.from('chat_messages').insert({
      sender_id: user.id,
      message: text.trim(),
      mentions: mentionIds,
    });

    if (error) console.error('Error sending message:', error);
  }, [user]);

  // Mark as read
  const markAsRead = useCallback(async () => {
    if (!user) return;
    const now = new Date().toISOString();
    lastReadAt.current = now;
    setUnreadCount(0);

    await supabase.from('chat_read_status').upsert(
      { user_id: user.id, last_read_at: now },
      { onConflict: 'user_id' }
    );
  }, [user]);

  // Fetch unread count
  const fetchUnreadCount = useCallback(async () => {
    if (!user || isChatOpen) return;

    const { data: readData } = await supabase
      .from('chat_read_status')
      .select('last_read_at')
      .eq('user_id', user.id)
      .maybeSingle();

    const lr = readData?.last_read_at || '1970-01-01T00:00:00Z';
    lastReadAt.current = lr;

    const { count, error } = await supabase
      .from('chat_messages')
      .select('*', { count: 'exact', head: true })
      .gt('created_at', lr);

    if (!error && count) setUnreadCount(count);
  }, [user, isChatOpen]);

  // A new message, from realtime or the poll: appended once, the mention
  // toast and the unread count as realtime always gave them.
  const takeIn = useCallback(async (raw: any) => {
    if (!user || !raw?.id || seenIds.current.has(raw.id)) return;
    seenIds.current.add(raw.id);
    const enriched = await enrichMessage(raw);
    setMessages(prev => (prev.some(m => m.id === enriched.id) ? prev : [...prev, enriched]));

    // Check if mentioned
    const mentions: string[] = raw.mentions || [];
    if (mentions.includes(user.id) && raw.sender_id !== user.id) {
      const senderProfile = await resolveProfile(raw.sender_id);
      // Use dynamic import to avoid circular deps
      const { toast } = await import('sonner');
      toast.info(`You were mentioned by ${senderProfile.first_name}`);
    }

    if (!isChatOpenRef.current && raw.sender_id !== user.id) {
      setUnreadCount(prev => prev + 1);
    }
  }, [user, enrichMessage, resolveProfile]);

  // Realtime subscription
  useEffect(() => {
    if (!user) return;

    const channel = supabase
      .channel('chat-realtime')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'chat_messages' },
        (payload) => { void takeIn(payload.new); }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, takeIn]);

  // Realtime no longer delivers under the session-gated RLS: every 5 s read
  // the messages newer than the newest one read (at or after it, by id, so a
  // message sharing its time is not lost). The first read only sets the mark.
  useEffect(() => {
    if (!user) return;
    let stopped = false;
    const poll = async () => {
      if (pollMark.current === null) {
        const { data, error } = await supabase
          .from('chat_messages')
          .select('id, created_at')
          .order('created_at', { ascending: false })
          .limit(1);
        if (error) throw error;
        if (stopped) return;
        pollMark.current = data?.[0]?.created_at ?? '1970-01-01T00:00:00Z';
        (data || []).forEach((r) => seenIds.current.add(r.id));
        return;
      }
      const { data, error } = await supabase
        .from('chat_messages')
        .select('*')
        .gte('created_at', pollMark.current)
        .order('created_at', { ascending: true })
        .limit(200);
      if (error) throw error;
      if (stopped) return;
      for (const row of data || []) {
        if (row.created_at > (pollMark.current ?? '')) pollMark.current = row.created_at;
        await takeIn(row);
      }
    };
    void poll().catch(() => { /* the poller retries */ });
    const stop = startLivePoll(poll, LIVE_POLL.chat);
    return () => { stopped = true; stop(); };
  }, [user, takeIn]);

  // Initial load + unread count
  useEffect(() => {
    if (user) {
      fetchUnreadCount();
    }
  }, [user, fetchUnreadCount]);

  return {
    messages,
    isLoading,
    hasMore,
    unreadCount,
    isChatOpen,
    setIsChatOpen,
    loadMessages,
    loadMore,
    sendMessage,
    markAsRead,
  };
};
