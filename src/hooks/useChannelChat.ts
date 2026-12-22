import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';

export interface ChannelMessage {
  id: string;
  channel_id: string;
  sender_id: string;
  sender_name: string;
  sender_role: string;
  message: string;
  mentions: string[];
  created_at: string;
}

export interface ChatChannel {
  id: string;
  channel_type: 'group' | 'dm';
  name: string | null;
  created_at: string;
  // Computed fields
  otherUserName?: string;
  otherUserId?: string;
  unreadCount?: number;
  lastMessage?: string;
  lastMessageAt?: string;
}

interface ProfileCache {
  [key: string]: { first_name: string; role: string };
}

const PAGE_SIZE = 30;

export const useChannelChat = () => {
  const { user } = useAuth();
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChannelMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const profileCache = useRef<ProfileCache>({});
  // Messages already taken in (a live read or a channel load), by id:
  // a message is appended, counted and toasted once, whichever brings it.
  const seenIds = useRef<Set<string>>(new Set());
  // The newest created_at a live read has seen; null until it first reads.
  const pollMark = useRef<string | null>(null);
  const activeChannelRef = useRef<string | null>(activeChannelId);
  activeChannelRef.current = activeChannelId;
  const channelIdsRef = useRef<string[]>([]);

  const totalUnread = channels.reduce((sum, ch) => sum + (ch.unreadCount || 0), 0);

  const resolveProfile = useCallback(async (userId: string): Promise<{ first_name: string; role: string }> => {
    if (profileCache.current[userId]) return profileCache.current[userId];
    const { data: profile } = await supabase.from('profiles').select('first_name').eq('user_id', userId).maybeSingle();
    const { data: roleData } = await supabase.from('user_roles').select('role').eq('user_id', userId).maybeSingle();
    const result = { first_name: profile?.first_name || 'Unknown', role: roleData?.role || 'employee' };
    profileCache.current[userId] = result;
    return result;
  }, []);

  // Batched counterpart to resolveProfile — used by fetchChannels below so N
  // DM channels cost 2 queries total instead of 2 per channel. Warms the same
  // cache resolveProfile reads from, and skips ids already cached.
  const resolveProfiles = useCallback(async (userIds: string[]): Promise<void> => {
    const missing = [...new Set(userIds)].filter((id) => !profileCache.current[id]);
    if (missing.length === 0) return;
    const [{ data: profiles }, { data: roles }] = await Promise.all([
      supabase.from('profiles').select('user_id, first_name').in('user_id', missing),
      supabase.from('user_roles').select('user_id, role').in('user_id', missing),
    ]);
    const roleMap = new Map((roles || []).map((r) => [r.user_id, r.role]));
    const nameMap = new Map((profiles || []).map((p) => [p.user_id, p.first_name]));
    missing.forEach((id) => {
      profileCache.current[id] = { first_name: nameMap.get(id) || 'Unknown', role: roleMap.get(id) || 'employee' };
    });
  }, []);

  // Fetch channels the user is a member of
  const fetchChannels = useCallback(async () => {
    if (!user) return;

    // Get all channel IDs the user is a member of
    const { data: memberships, error: membershipError } = await supabase
      .from('chat_channel_members')
      .select('channel_id')
      .eq('user_id', user.id);
    // A failed read is not "a member of nothing" (which joins the groups below).
    if (membershipError) throw membershipError;

    if (!memberships || memberships.length === 0) {
      // Auto-join group channels
      const { data: groupChannels } = await supabase
        .from('chat_channels')
        .select('*')
        .eq('channel_type', 'group');

      if (groupChannels && groupChannels.length > 0) {
        for (const ch of groupChannels) {
          await supabase.from('chat_channel_members').insert({ channel_id: ch.id, user_id: user.id });
        }
        // Refetch
        return fetchChannels();
      }
      setChannels([]);
      return;
    }

    const channelIds = memberships.map(m => m.channel_id);
    const { data: channelData, error: channelError } = await supabase
      .from('chat_channels')
      .select('*')
      .in('id', channelIds)
      .order('created_at');

    if (channelError) throw channelError;
    if (!channelData) { setChannels([]); return; }

    // Everything below used to be a `for` loop awaiting 3-5 Supabase calls
    // PER channel (DM partner lookup, unread HEAD-count, last message) —
    // with 16 channels that's ~80 sequential round trips on every page load,
    // confirmed live 2026-09-03 as the main cause of the app feeling slow,
    // and the burst of near-identical HEAD+count=exact requests also
    // triggered a wall of 503s from Cloudflare's rate limiting in front of
    // Supabase. Replaced with a fixed number of batched queries regardless
    // of channel count.
    const dmChannelIds = channelData.filter((c) => c.channel_type === 'dm').map((c) => c.id);
    const [{ data: readStatuses, error: readError }, { data: dmMembers, error: dmError }] = await Promise.all([
      supabase
        .from('chat_channel_read_status')
        .select('channel_id, last_read_at')
        .eq('user_id', user.id)
        .in('channel_id', channelIds),
      dmChannelIds.length
        ? supabase
            .from('chat_channel_members')
            .select('channel_id, user_id')
            .in('channel_id', dmChannelIds)
            .neq('user_id', user.id)
        : Promise.resolve({ data: [] as { channel_id: string; user_id: string }[], error: null }),
    ]);
    if (readError || dmError) throw readError || dmError;

    const readMap = new Map((readStatuses || []).map(r => [r.channel_id, r.last_read_at]));
    const dmOtherUserMap = new Map((dmMembers || []).map((m) => [m.channel_id, m.user_id]));
    await resolveProfiles([...dmOtherUserMap.values()]);

    // One bulk fetch of every channel's messages instead of a per-channel
    // unread-count + last-message pair. This firm's chat history is small
    // (a few dozen messages across all channels at the time of this fix) —
    // the cap below is a generous, pragmatic bound for that scale, not a
    // true aggregate query; if message volume grows enough to threaten it, a
    // Postgres RPC doing the GROUP BY server-side would be the next step.
    const { data: allMessages, error: messagesError } = await supabase
      .from('chat_channel_messages')
      .select('id, channel_id, sender_id, message, created_at')
      .in('channel_id', channelIds)
      .order('created_at', { ascending: false })
      .limit(5000);
    if (messagesError) throw messagesError;
    // Counted here already: a live read (below) takes in only what is newer.
    (allMessages || []).forEach((m) => seenIds.current.add(m.id));
    if (pollMark.current === null) pollMark.current = allMessages?.[0]?.created_at ?? '1970-01-01T00:00:00Z';

    const lastMessageByChannel = new Map<string, { message: string; created_at: string }>();
    const unreadByChannel = new Map<string, number>();
    (allMessages || []).forEach((m) => {
      if (!lastMessageByChannel.has(m.channel_id)) {
        lastMessageByChannel.set(m.channel_id, { message: m.message, created_at: m.created_at });
      }
      const lastRead = readMap.get(m.channel_id) || '1970-01-01T00:00:00Z';
      if (m.sender_id !== user.id && m.created_at > lastRead) {
        unreadByChannel.set(m.channel_id, (unreadByChannel.get(m.channel_id) || 0) + 1);
      }
    });

    const enriched: ChatChannel[] = channelData.map((ch) => {
      const otherUserId = ch.channel_type === 'dm' ? dmOtherUserMap.get(ch.id) : undefined;
      const lastMsg = lastMessageByChannel.get(ch.id);
      return {
        ...ch,
        channel_type: ch.channel_type as 'group' | 'dm',
        otherUserName: otherUserId ? profileCache.current[otherUserId]?.first_name : undefined,
        otherUserId,
        unreadCount: unreadByChannel.get(ch.id) || 0,
        lastMessage: lastMsg?.message,
        lastMessageAt: lastMsg?.created_at,
      };
    });

    // Collapse duplicate DM channels for the same user into one row (keep the
    // most recently active channel, fold unread counts into it) so a person
    // never appears more than once even if stray duplicate channels exist.
    const dmByUser = new Map<string, ChatChannel>();
    const deduped: ChatChannel[] = [];
    for (const ch of enriched) {
      if (ch.channel_type === 'dm' && ch.otherUserId) {
        const existing = dmByUser.get(ch.otherUserId);
        if (!existing) {
          dmByUser.set(ch.otherUserId, ch);
          deduped.push(ch);
          continue;
        }
        const existingTime = new Date(existing.lastMessageAt || existing.created_at).getTime();
        const chTime = new Date(ch.lastMessageAt || ch.created_at).getTime();
        if (chTime > existingTime) {
          ch.unreadCount = (ch.unreadCount || 0) + (existing.unreadCount || 0);
          deduped[deduped.indexOf(existing)] = ch;
          dmByUser.set(ch.otherUserId, ch);
        } else {
          existing.unreadCount = (existing.unreadCount || 0) + (ch.unreadCount || 0);
        }
      } else {
        deduped.push(ch);
      }
    }

    // Sort: group first, then DMs by last message
    deduped.sort((a, b) => {
      if (a.channel_type === 'group' && b.channel_type !== 'group') return -1;
      if (a.channel_type !== 'group' && b.channel_type === 'group') return 1;
      const aTime = a.lastMessageAt || a.created_at;
      const bTime = b.lastMessageAt || b.created_at;
      return new Date(bTime).getTime() - new Date(aTime).getTime();
    });

    channelIdsRef.current = channelIds;
    // The conversation open now keeps its count: it is being read.
    setChannels(prev => deduped.map((ch) => {
      const open = ch.id === activeChannelRef.current ? prev.find((p) => p.id === ch.id) : undefined;
      return open ? { ...ch, unreadCount: open.unreadCount } : ch;
    }));
  }, [user, resolveProfiles]);

  // Load messages for active channel
  const loadMessages = useCallback(async (channelId?: string, before?: string) => {
    const cid = channelId || activeChannelId;
    if (!cid) return;

    setIsLoading(true);
    try {
      let query = supabase
        .from('chat_channel_messages')
        .select('*')
        .eq('channel_id', cid)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE);

      if (before) query = query.lt('created_at', before);

      const { data, error } = await query;
      if (error) throw error;

      if (!data || data.length < PAGE_SIZE) setHasMore(false);
      else setHasMore(true);

      const enriched: ChannelMessage[] = await Promise.all(
        (data || []).map(async (msg) => {
          const profile = await resolveProfile(msg.sender_id);
          return {
            id: msg.id,
            channel_id: msg.channel_id,
            sender_id: msg.sender_id,
            sender_name: profile.first_name,
            sender_role: profile.role,
            message: msg.message,
            mentions: msg.mentions || [],
            created_at: msg.created_at,
          };
        })
      );

      enriched.forEach((m) => seenIds.current.add(m.id));
      const sorted = enriched.reverse();
      if (before) {
        setMessages(prev => [...sorted, ...prev]);
      } else {
        setMessages(sorted);
      }
    } finally {
      setIsLoading(false);
    }
  }, [activeChannelId, resolveProfile]);

  // Mark channel as read
  const markAsRead = useCallback(async (channelId?: string) => {
    if (!user) return;
    const cid = channelId || activeChannelId;
    if (!cid) return;

    await supabase.from('chat_channel_read_status').upsert(
      { channel_id: cid, user_id: user.id, last_read_at: new Date().toISOString() },
      { onConflict: 'channel_id,user_id' }
    );

    setChannels(prev => prev.map(ch =>
      ch.id === cid ? { ...ch, unreadCount: 0 } : ch
    ));
  }, [user, activeChannelId]);

  // Start or find DM with a user
  const startDM = useCallback(async (otherUserId: string): Promise<string | null> => {
    if (!user) return null;

    // Find existing DM channel(s) with this user
    const { data: myChannels } = await supabase
      .from('chat_channel_members')
      .select('channel_id')
      .eq('user_id', user.id);

    const matchingDmIds: string[] = [];
    if (myChannels) {
      for (const mc of myChannels) {
        const { data: ch } = await supabase
          .from('chat_channels')
          .select('id')
          .eq('id', mc.channel_id)
          .eq('channel_type', 'dm')
          .maybeSingle();

        if (ch) {
          const { data: otherMember } = await supabase
            .from('chat_channel_members')
            .select('user_id')
            .eq('channel_id', ch.id)
            .eq('user_id', otherUserId)
            .maybeSingle();

          if (otherMember) matchingDmIds.push(ch.id);
        }
      }
    }

    if (matchingDmIds.length > 0) {
      // If duplicates exist, reuse the one with the most recent message so this
      // matches the channel the deduped list shows.
      const { data: latest } = await supabase
        .from('chat_channel_messages')
        .select('channel_id, created_at')
        .in('channel_id', matchingDmIds)
        .order('created_at', { ascending: false })
        .limit(1);
      const chosen = latest?.[0]?.channel_id || matchingDmIds[0];
      setActiveChannelId(chosen);
      return chosen;
    }

    // Create new DM channel
    const { data: newChannel, error } = await supabase
      .from('chat_channels')
      .insert({ channel_type: 'dm', created_by: user.id })
      .select()
      .single();

    if (error || !newChannel) return null;

    // Add both members
    await supabase.from('chat_channel_members').insert([
      { channel_id: newChannel.id, user_id: user.id },
      { channel_id: newChannel.id, user_id: otherUserId },
    ]);

    setActiveChannelId(newChannel.id);
    await fetchChannels();
    return newChannel.id;
  }, [user, fetchChannels]);

  // Select channel
  const selectChannel = useCallback((channelId: string) => {
    setActiveChannelId(channelId);
    setMessages([]);
    setHasMore(true);
  }, []);

  // A new message, from a live read: taken in once (the active channel's list, the channel row's last
  // message and unread count, the mention toast).
  const takeIn = useCallback(async (msg: any) => {
    if (!user || !msg?.id || seenIds.current.has(msg.id)) return;
    seenIds.current.add(msg.id);
    const profile = await resolveProfile(msg.sender_id);
    const enriched: ChannelMessage = {
      id: msg.id,
      channel_id: msg.channel_id,
      sender_id: msg.sender_id,
      sender_name: profile.first_name,
      sender_role: profile.role,
      message: msg.message,
      mentions: msg.mentions || [],
      created_at: msg.created_at,
    };
    const activeId = activeChannelRef.current;

    // If it's for the active channel, add to messages
    if (msg.channel_id === activeId) {
      setMessages(prev => (prev.some(m => m.id === enriched.id) ? prev : [...prev, enriched]));
    }

    // Update channel list (unread, last message). Don't bump unread for
    // the user's own messages or for the channel they're currently viewing.
    const isOwnMessage = msg.sender_id === user.id;
    const isActiveChannel = msg.channel_id === activeId;
    setChannels(prev => prev.map(ch => {
      if (ch.id === msg.channel_id) {
        return {
          ...ch,
          lastMessage: msg.message,
          lastMessageAt: msg.created_at,
          unreadCount: isActiveChannel || isOwnMessage ? (ch.unreadCount || 0) : (ch.unreadCount || 0) + 1,
        };
      }
      return ch;
    }));

    // Mention notification
    if (msg.mentions?.includes(user.id) && msg.sender_id !== user.id) {
      const { toast } = await import('sonner');
      toast.info(`${profile.first_name} mentioned you`);
    }
  }, [user, resolveProfile]);

  // Reads the user's channels' messages newer than the newest one read, with
  // a minute's overlap (a message can commit a moment after a later one;
  // seenIds drops the repeats). The first read only sets the mark.
  const readNew = useCallback(async () => {
    const ids = channelIdsRef.current;
    if (!user || ids.length === 0) return;
    if (pollMark.current === null) {
      const { data, error } = await supabase
        .from('chat_channel_messages')
        .select('id, created_at')
        .in('channel_id', ids)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      if (pollMark.current !== null) return;
      pollMark.current = data?.[0]?.created_at ?? '1970-01-01T00:00:00Z';
      (data || []).forEach((r) => seenIds.current.add(r.id));
      return;
    }
    const { data, error } = await supabase
      .from('chat_channel_messages')
      .select('*')
      .in('channel_id', ids)
      .gte('created_at', new Date(Date.parse(pollMark.current) - 60_000).toISOString())
      .order('created_at', { ascending: true })
      .limit(1000);
    if (error) throw error;
    for (const row of data || []) {
      if (row.created_at > (pollMark.current ?? '')) pollMark.current = row.created_at;
      await takeIn(row);
    }
  }, [user, takeIn]);

  // New messages; and a group or direct message this person was put into (or taken out of).
  useLiveChanges(['chat_channel_messages'], { enabled: !!user }, readNew);
  useLiveChanges(['chat_channels', 'chat_channel_members'], { enabled: !!user }, fetchChannels);

  // Send message
  const sendMessage = useCallback(async (text: string, mentionIds: string[]) => {
    if (!user || !activeChannelId || !text.trim()) return;

    await supabase.from('chat_channel_messages').insert({
      channel_id: activeChannelId,
      sender_id: user.id,
      message: text.trim(),
      mentions: mentionIds,
    });
    // The sender's own message appears at once (live updates tell only of others').
    await readNew().catch(() => { /* it comes with the next message */ });
  }, [user, activeChannelId, readNew]);

  // Initial load
  useEffect(() => {
    if (user) void fetchChannels().catch((err) => console.error('Error loading channels:', err));
  }, [user, fetchChannels]);

  return {
    channels,
    activeChannelId,
    messages,
    isLoading,
    hasMore,
    totalUnread,
    selectChannel,
    loadMessages,
    sendMessage,
    markAsRead,
    startDM,
    fetchChannels,
    loadMore: useCallback(() => {
      if (messages.length > 0 && hasMore && !isLoading) {
        loadMessages(undefined, messages[0].created_at);
      }
    }, [messages, hasMore, isLoading, loadMessages]),
  };
};
