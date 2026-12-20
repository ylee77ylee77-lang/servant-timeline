"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  FileText,
  Loader2,
  MessageCircle,
  Mic,
  MicOff,
  Volume2,
  Paperclip,
  Pencil,
  Phone,
  PhoneOff,
  Send,
  X,
} from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { SystemAvatar } from "@/components/profile/SystemAvatar";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { normalizeAvatarConfig, type AvatarConfig } from "@/lib/profile/avatar";
import { createRingtoneWav } from "@/lib/communications/ringtone-wave";
import { acquireVoiceCaptureStream, stopVoiceCaptureStream } from "@/lib/voice/ios-audio-session";
import { createConversationCache } from "@/lib/communications/conversation-cache";
import { getChatKeyboardBounds, type ChatKeyboardBounds } from "@/lib/communications/chat-viewport";
import { MessageVoiceRecorder } from "@/components/communications/MessageVoiceRecorder";
import { HandwritingComposer } from "@/components/communications/HandwritingComposer";
import { useCommunicationPresence } from "@/lib/communications/use-communication-presence";
import { presenceLabel } from "@/lib/communications/presence";

type Peer = {
  id: string;
  displayName: string;
  avatarConfig: AvatarConfig;
  unreadCount: number;
};

type ChatMessage = {
  id: string;
  senderId: string;
  recipientId: string;
  messageType: "text" | "image" | "file";
  deliveryStatus?: "sending" | "failed" | "sent";
  body: string;
  attachmentName: string;
  attachmentMime: string;
  attachmentSize: number;
  attachmentUrl: string;
  editedAt: string | null;
  retractedAt: string | null;
  readAt: string | null;
  createdAt: string;
};

type CallRow = {
  id: string;
  caller_id: string;
  callee_id: string;
  status: "ringing" | "accepted" | "declined" | "ended" | "missed";
  answered_at: string | null;
  ended_at: string | null;
  created_at: string;
};

type IceServerResponse = {
  iceServers?: RTCIceServer[];
  relayAvailable?: boolean;
  relayReason?: string;
  costGuardDiagnostic?: string | null;
  turnUsagePercent?: number;
  warning?: string;
};

type CallSignal = {
  id: number;
  call_id: string;
  sender_id: string;
  signal_type: "offer" | "answer" | "ice";
  payload: Record<string, unknown>;
};


// Set an upper bound for waiting on Cloudflare before negotiating WebRTC.
// When the free-tier guard is slow/unavailable, use STUN only; never issue
// unrestricted TURN credentials.
function resolveIceServersForCall(
  pending: Promise<RTCIceServer[]>,
  waitMs = 1_800
): Promise<RTCIceServer[]> {
  const stunOnly: RTCIceServer[] = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (servers: RTCIceServer[]) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(servers);
    };
    timer = setTimeout(() => finish(stunOnly), waitMs);
    void pending.then(finish, () => finish(stunOnly));
  });
}

function apiHeaders(accessToken: string, json = false) {
  return {
    Authorization: `Bearer ${accessToken}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function formatFileSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

type RealtimeMessageEvent = "INSERT" | "UPDATE";

function realtimeRowToMessage(
  row: Record<string, unknown>,
  existing?: ChatMessage
): ChatMessage {
  const rawType = String(row.message_type ?? existing?.messageType ?? "text");
  const messageType: ChatMessage["messageType"] =
    rawType === "image" || rawType === "file" ? rawType : "text";
  const retractedAt = row.retracted_at === undefined
    ? existing?.retractedAt ?? null
    : row.retracted_at
      ? String(row.retracted_at)
      : null;

  return {
    id: String(row.id ?? existing?.id ?? ""),
    senderId: String(row.sender_id ?? existing?.senderId ?? ""),
    recipientId: String(row.recipient_id ?? existing?.recipientId ?? ""),
    messageType,
    body: retractedAt ? "" : String(row.body ?? existing?.body ?? ""),
    attachmentName: retractedAt ? "" : String(row.attachment_name ?? existing?.attachmentName ?? ""),
    attachmentMime: retractedAt ? "" : String(row.attachment_mime ?? existing?.attachmentMime ?? ""),
    attachmentSize: retractedAt ? 0 : Number(row.attachment_size ?? existing?.attachmentSize ?? 0),
    attachmentUrl: retractedAt ? "" : existing?.attachmentUrl ?? "",
    editedAt: row.edited_at === undefined
      ? existing?.editedAt ?? null
      : row.edited_at
        ? String(row.edited_at)
        : null,
    retractedAt,
    readAt: row.read_at === undefined
      ? existing?.readAt ?? null
      : row.read_at
        ? String(row.read_at)
        : null,
    createdAt: String(row.created_at ?? existing?.createdAt ?? new Date().toISOString()),
  };
}

function upsertMessage(current: ChatMessage[], message: ChatMessage) {
  const index = current.findIndex((item) => item.id === message.id);
  if (index < 0) {
    return [...current, message].sort(
      (left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
    );
  }

  const next = [...current];
  next[index] = message;
  return next;
}

function renderLinkedText(text: string) {
  const urlPattern = /(https?:\/\/[^\s]+)/g;
  return text.split(urlPattern).map((part, index) => {
    if (!/^https?:\/\//i.test(part)) return <span key={index}>{part}</span>;
    return (
      <a
        key={index}
        href={part}
        target="_blank"
        rel="noreferrer noopener"
        className="break-all font-bold underline underline-offset-2"
      >
        {part}
      </a>
    );
  });
}

export function CommunicationHub() {
  const { session, isAdmin, isCoordinator } = useAuth();
  const canUse = isAdmin || isCoordinator;
  const [open, setOpen] = useState(false);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [selectedPeerId, setSelectedPeerId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [loadingPeers, setLoadingPeers] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [chatKeyboardBounds, setChatKeyboardBounds] = useState<ChatKeyboardBounds | null>(null);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [composerMode, setComposerMode] = useState<"voice" | "handwriting" | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [incomingCall, setIncomingCall] = useState<CallRow | null>(null);
  const [activeCall, setActiveCall] = useState<CallRow | null>(null);
  const [callState, setCallState] = useState<"idle" | "ringing" | "connecting" | "connected">("idle");
  const [muted, setMuted] = useState(false);
  const [ringtoneBlocked, setRingtoneBlocked] = useState(false);
  const [preparingCall, setPreparingCall] = useState(false);

  const selectedPeer = peers.find((peer) => peer.id === selectedPeerId) ?? null;
  const presence = useCommunicationPresence(session?.access_token, canUse, open && !selectedPeer);
  const totalUnread = useMemo(
    () => peers.reduce((sum, peer) => sum + peer.unreadCount, 0),
    [peers]
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedPeerIdRef = useRef(selectedPeerId);
  const openRef = useRef(open);
  const callStateRef = useRef(callState);
  const pendingMessagesRef = useRef(new Map<string, ChatMessage>());
  // Small, session-only cache: do not persist private messages to local storage.
  const conversationCacheRef = useRef(createConversationCache<ChatMessage>());
  const conversationRequestsRef = useRef(new Map<string, Promise<ChatMessage[]>>());
  const refreshedAudioIdsRef = useRef(new Set<string>());
  const peersRequestRef = useRef<Promise<void> | null>(null);
  const peersFetchedAtRef = useRef(0);
  const peersLoadedRef = useRef(false);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const ringtoneAudioRef = useRef<HTMLAudioElement | null>(null);
  const ringtoneTestTimerRef = useRef<number | null>(null);
  const activeCallRef = useRef<CallRow | null>(null);
  const isCallerRef = useRef(false);
  const processedSignalsRef = useRef(new Set<number>());
  const processedMessageInsertIdsRef = useRef(new Set<string>());
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const ringTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  useEffect(() => {
    selectedPeerIdRef.current = selectedPeerId;
    openRef.current = open;
    callStateRef.current = callState;
  }, [selectedPeerId, open, callState]);

  const requestJson = useCallback(async (url: string, init?: RequestInit) => {
    const response = await fetch(url, {
      ...init,
      headers: {
        ...apiHeaders(session.access_token, init?.body != null && !(init.body instanceof FormData)),
        ...(init?.headers || {}),
      },
      cache: "no-store",
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || "目前無法完成操作。");
    return data;
  }, [session.access_token]);

  // A real media element is more reliable than an AudioContext for iOS Safari/PWA.
  // Browsers still require a user gesture to authorize sound playback.
  useEffect(() => {
    const audio = ringtoneAudioRef.current;
    if (!audio) return;
    const url = URL.createObjectURL(createRingtoneWav());
    audio.src = url;
    audio.volume = 0.8;
    audio.load();
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, []);

  const stopRingtone = useCallback(() => {
    if (ringtoneTestTimerRef.current) {
      window.clearTimeout(ringtoneTestTimerRef.current);
      ringtoneTestTimerRef.current = null;
    }
    const audio = ringtoneAudioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      navigator.vibrate(0);
    }
  }, []);

  const playRingtone = useCallback(async (): Promise<boolean> => {
    const audio = ringtoneAudioRef.current;
    if (!audio) return false;
    try {
      audio.currentTime = 0;
      await audio.play();
      setRingtoneBlocked(false);
      if ("vibrate" in navigator) {
        navigator.vibrate([180, 90, 180]);
      }
      return true;
    } catch {
      setRingtoneBlocked(true);
      return false;
    }
  }, []);

  const testRingtone = useCallback(() => {
    stopRingtone();
    // Calling play() synchronously from this click is critical for Safari.
    void playRingtone().then((played) => {
      if (played && !incomingCall) {
        ringtoneTestTimerRef.current = window.setTimeout(stopRingtone, 1500);
      }
    });
  }, [incomingCall, playRingtone, stopRingtone]);

  const incomingCallId = incomingCall?.id ?? "";

  useEffect(() => {
    if (!incomingCallId) {
      stopRingtone();
      return;
    }
    // Begin playback on the next task so the effect does not synchronously
    // update React state when iOS blocks autoplay.
    const playbackTimer = window.setTimeout(() => {
      void playRingtone();
    }, 0);

    const resumeWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void playRingtone();
      } else {
        stopRingtone();
      }
    };
    document.addEventListener("visibilitychange", resumeWhenVisible);
    return () => {
      window.clearTimeout(playbackTimer);
      document.removeEventListener("visibilitychange", resumeWhenVisible);
      stopRingtone();
    };
  }, [incomingCallId, playRingtone, stopRingtone]);

  useEffect(() => () => stopRingtone(), [stopRingtone]);

  const acquireMicrophone = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("此瀏覽器不支援麥克風，無法使用語音通話。");
    }
    try {
      return await acquireVoiceCaptureStream(() => navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      }));
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        throw new Error("請在瀏覽器中允許此網站使用麥克風，才能進行語音通話。");
      }
      if (error instanceof DOMException && error.name === "NotFoundError") {
        throw new Error("沒有找到可用的麥克風，請確認裝置設定。");
      }
      throw error;
    }
  }, []);

  const loadPeers = useCallback((force = false): Promise<void> => {
    if (!canUse) return Promise.resolve();
    // Multiple startup subscriptions and the chat button can request peers at
    // nearly the same instant. Reuse one request rather than issuing duplicates.
    if (peersRequestRef.current) return peersRequestRef.current;
    if (!force && peersLoadedRef.current && Date.now() - peersFetchedAtRef.current < 5_000) {
      return Promise.resolve();
    }

    // Once the list has loaded, keep it visible while the latest unread counts
    // and profile information are refreshed in the background.
    if (!peersLoadedRef.current) setLoadingPeers(true);

    const task = (async () => {
      try {
        const data = await requestJson("/api/communications/peers");
        setPeers(
          Array.isArray(data?.peers)
            ? data.peers.map((peer: Peer) => ({
                ...peer,
                avatarConfig: normalizeAvatarConfig(peer.avatarConfig),
              }))
            : []
        );
        peersLoadedRef.current = true;
        peersFetchedAtRef.current = Date.now();
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "無法讀取聯絡人。");
      } finally {
        setLoadingPeers(false);
      }
    })();

    peersRequestRef.current = task;
    void task.then(() => {
      if (peersRequestRef.current === task) peersRequestRef.current = null;
    });
    return task;
  }, [canUse, requestJson]);

  const markRead = useCallback(async (peerId: string) => {
    if (!peerId) return;
    await requestJson("/api/communications/messages", {
      method: "PATCH",
      body: JSON.stringify({ action: "read", peerId }),
    }).catch(() => undefined);
  }, [requestJson]);

  const fetchConversation = useCallback((peerId: string): Promise<ChatMessage[]> => {
    // Reuse the request if a preview prefetch, conversation opening and a
    // Realtime refresh happen before the first request has settled.
    const pending = conversationRequestsRef.current.get(peerId);
    if (pending) return pending;

    const task: Promise<ChatMessage[]> = requestJson(
      `/api/communications/messages?peerId=${encodeURIComponent(peerId)}`
    ).then((data) => Array.isArray(data?.messages) ? data.messages as ChatMessage[] : []);
    conversationRequestsRef.current.set(peerId, task);
    // Both fulfillment and rejection remove the pending slot; no rejected
    // promise is left unhandled, and the caller still receives the error.
    const clear = () => {
      if (conversationRequestsRef.current.get(peerId) === task) {
        conversationRequestsRef.current.delete(peerId);
      }
    };
    void task.then(clear, clear);
    return task;
  }, [requestJson]);

  const prefetchConversation = useCallback((peerId: string) => {
    if (!peerId || conversationCacheRef.current.has(peerId)) return;
    void fetchConversation(peerId).then((rows) => {
      if (!conversationCacheRef.current.has(peerId)) {
        conversationCacheRef.current.set(peerId, rows);
      }
    }).catch(() => undefined);
  }, [fetchConversation]);

  const loadMessages = useCallback(async (
    peerId: string,
    markAsRead = true,
    showLoading = true
  ) => {
    if (!peerId) return;
    const cached = conversationCacheRef.current.has(peerId);
    if (showLoading && !cached) setLoadingMessages(true);
    try {
      const savedMessages = await fetchConversation(peerId);
      // Authorized server data only; snapshots belong to this mounted user
      // session and are refreshed every time the conversation is reopened.
      conversationCacheRef.current.set(peerId, savedMessages);
      if (selectedPeerIdRef.current !== peerId) return;

      const confirmedIds = new Set(savedMessages.map((message) => message.id));
      for (const id of confirmedIds) pendingMessagesRef.current.delete(id);
      const pending = Array.from(pendingMessagesRef.current.values())
        .filter((message) => message.senderId === session.user.id && message.recipientId === peerId);
      setMessages((current) => {
        // Keep local sends visible if the GET started before the POST finished.
        const unsynced = current.filter((message) =>
          message.senderId === session.user.id
          && message.recipientId === peerId
          && !confirmedIds.has(message.id)
        );
        return [...pending, ...unsynced].reduce(
          (all, item) => upsertMessage(all, item),
          savedMessages
        );
      });
      if (markAsRead) {
        setPeers((current) => current.map((peer) =>
          peer.id === peerId ? { ...peer, unreadCount: 0 } : peer
        ));
        void markRead(peerId);
      }
    } catch (error) {
      if (selectedPeerIdRef.current === peerId) {
        setErrorMessage(error instanceof Error ? error.message : "無法讀取訊息。");
      }
    } finally {
      // An older peer's response must not remove the newly selected peer's
      // loading indicator.
      if (showLoading && selectedPeerIdRef.current === peerId) {
        setLoadingMessages(false);
      }
    }
  }, [fetchConversation, markRead, session.user.id]);

  const openConversation = useCallback((peerId: string) => {
    // Update the ref synchronously so a fast response from another peer can
    // never overwrite the selected conversation on this click.
    selectedPeerIdRef.current = peerId;
    const cached = conversationCacheRef.current.get(peerId);
    setMessages(cached ?? []);
    setLoadingMessages(cached === undefined);
    setErrorMessage("");
    setSelectedPeerId(peerId);
  }, []);

  // Keep the cached snapshot current after an optimistic send or a Realtime
  // update. Only already-authorized, already-fetched conversations are cached.
  useEffect(() => {
    if (selectedPeerId && conversationCacheRef.current.has(selectedPeerId)) {
      conversationCacheRef.current.set(selectedPeerId, messages);
    }
  }, [messages, selectedPeerId]);

  const handleRealtimeMessage = useCallback((
    row: Record<string, unknown>,
    eventType: RealtimeMessageEvent
  ) => {
    const messageId = String(row.id || "");
    const senderId = String(row.sender_id || "");
    const recipientId = String(row.recipient_id || "");
    const currentUserId = session.user.id;

    if (
      !messageId
      || (senderId !== currentUserId && recipientId !== currentUserId)
    ) {
      return;
    }

    const peerId = senderId === currentUserId ? recipientId : senderId;
    if (!peerId) return;

    if (eventType === "INSERT") {
      if (processedMessageInsertIdsRef.current.has(messageId)) return;
      if (processedMessageInsertIdsRef.current.size >= 500) {
        processedMessageInsertIdsRef.current.clear();
      }
      processedMessageInsertIdsRef.current.add(messageId);
    }

    const cached = conversationCacheRef.current.get(peerId);
    if (cached) {
      const existing = cached.find((message) => message.id === messageId);
      conversationCacheRef.current.set(peerId, upsertMessage(
        cached, realtimeRowToMessage(row, existing)
      ));
    }

    const isSelectedConversation = selectedPeerIdRef.current === peerId;
    if (isSelectedConversation) {
      setMessages((current) => {
        const existing = current.find((message) => message.id === messageId);
        return upsertMessage(current, realtimeRowToMessage(row, existing));
      });
    }

    if (eventType === "INSERT" && recipientId === currentUserId) {
      if (openRef.current && isSelectedConversation) {
        setPeers((current) => current.map((peer) =>
          peer.id === peerId ? { ...peer, unreadCount: 0 } : peer
        ));
        void markRead(peerId);
      } else {
        setPeers((current) => current.map((peer) =>
          peer.id === peerId
            ? { ...peer, unreadCount: peer.unreadCount + 1 }
            : peer
        ));
      }
    }

    if (
      eventType === "INSERT"
      && isSelectedConversation
      && String(row.message_type || "") !== "text"
    ) {
      void loadMessages(peerId, false, false);
    }
  }, [loadMessages, markRead, session.user.id]);

  useEffect(() => {
    if (!canUse) return;
    const timer = window.setTimeout(() => {
      void loadPeers();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [canUse, loadPeers]);

  // Prefetch only the first two eligible conversations while the contact
  // list is visible. This is bounded and never marks unread messages as read.
  useEffect(() => {
    if (!open || selectedPeerId || peers.length === 0) return;
    const timer = window.setTimeout(() => {
      peers.slice(0, 2).forEach((peer) => prefetchConversation(peer.id));
    }, 100);
    return () => window.clearTimeout(timer);
  }, [open, selectedPeerId, peers, prefetchConversation]);

  useEffect(() => {
    if (!open || !selectedPeerId) return;
    const timer = window.setTimeout(() => {
      // Cached history is already on screen; refresh privately in the
      // background, without displaying a full-page spinner again.
      void loadMessages(selectedPeerId, true, !conversationCacheRef.current.has(selectedPeerId));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, selectedPeerId, loadMessages]);

  // The OS keyboard shrinks the *visual* viewport on iOS without necessarily
  // shrinking the layout viewport. Keep the conversation above the keyboard
  // without disabling browser zoom or changing other app screens.
  useEffect(() => {
    if (!open || !selectedPeerId) return;
    const viewport = window.visualViewport;
    let baseHeight = Math.max(window.innerHeight, viewport?.height ?? 0);
    let frame = 0;

    const update = () => {
      frame = 0;
      const focused = document.activeElement === chatInputRef.current;
      const next = getChatKeyboardBounds({
        focused,
        baseHeight,
        height: viewport?.height ?? window.innerHeight,
        width: viewport?.width ?? window.innerWidth,
        top: viewport?.offsetTop ?? 0,
        left: viewport?.offsetLeft ?? 0,
      });
      setChatKeyboardBounds((current) => (
        current?.top === next?.top
        && current?.left === next?.left
        && current?.height === next?.height
        && current?.width === next?.width
          ? current
          : next
      ));
      if (!focused) {
        baseHeight = Math.max(window.innerHeight, viewport?.height ?? 0);
      }
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
    };
  }, [open, selectedPeerId]);

  // Scroll only the chat message pane, not the entire page. scrollIntoView
  // could move the visual viewport unexpectedly when the iOS keyboard opens.
  useEffect(() => {
    if (open && selectedPeerId && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages, open, selectedPeerId]);

  const cleanupPeerConnection = useCallback(() => {
    if (ringTimeoutRef.current) {
      clearTimeout(ringTimeoutRef.current);
      ringTimeoutRef.current = null;
    }
    peerConnectionRef.current?.close();
    peerConnectionRef.current = null;
    stopVoiceCaptureStream(localStreamRef.current);
    localStreamRef.current = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    pendingIceRef.current = [];
    processedSignalsRef.current.clear();
    setMuted(false);
    setCallState("idle");
    setActiveCall(null);
    activeCallRef.current = null;
  }, []);

  const sendSignal = useCallback(async (
    callId: string,
    signalType: "offer" | "answer" | "ice",
    payload: Record<string, unknown>
  ) => {
    await requestJson("/api/communications/calls", {
      method: "POST",
      body: JSON.stringify({ action: "signal", callId, signalType, payload }),
    });
  }, [requestJson]);

  const flushPendingIce = useCallback(async () => {
    const pc = peerConnectionRef.current;
    if (!pc?.remoteDescription) return;
    const pending = [...pendingIceRef.current];
    pendingIceRef.current = [];
    for (const candidate of pending) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
  }, []);

  const processSignal = useCallback(async (signal: CallSignal) => {
    const call = activeCallRef.current;
    const pc = peerConnectionRef.current;
    if (!call || !pc || signal.call_id !== call.id || signal.sender_id === session.user.id) return;
    if (processedSignalsRef.current.has(Number(signal.id))) return;
    processedSignalsRef.current.add(Number(signal.id));

    if (signal.signal_type === "offer" && !isCallerRef.current) {
      await pc.setRemoteDescription(signal.payload as unknown as RTCSessionDescriptionInit);
      await flushPendingIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendSignal(call.id, "answer", {
        type: answer.type,
        sdp: answer.sdp,
      });
      return;
    }

    if (signal.signal_type === "answer" && isCallerRef.current) {
      await pc.setRemoteDescription(signal.payload as unknown as RTCSessionDescriptionInit);
      await flushPendingIce();
      return;
    }

    if (signal.signal_type === "ice") {
      const candidate = signal.payload as unknown as RTCIceCandidateInit;
      if (pc.remoteDescription) {
        await pc.addIceCandidate(candidate).catch(() => undefined);
      } else {
        pendingIceRef.current.push(candidate);
      }
    }
  }, [flushPendingIce, sendSignal, session.user.id]);

  const loadCallSignals = useCallback(async (callId: string) => {
    const data = await requestJson(`/api/communications/calls?callId=${encodeURIComponent(callId)}`);
    for (const signal of (data?.signals ?? []) as CallSignal[]) {
      await processSignal(signal);
    }
  }, [processSignal, requestJson]);

  const loadIceServers = useCallback(async (): Promise<RTCIceServer[]> => {
    try {
      const data = await requestJson("/api/communications/ice-servers") as IceServerResponse;

      if (data.warning) {
        setErrorMessage(data.warning);
      } else if (!data.relayAvailable && data.relayReason === "free-tier-95-percent") {
        setErrorMessage("TURN 已達免費額度 95% 保護門檻，已自動改用 P2P／STUN，避免產生費用。");
      } else if (
        !data.relayAvailable
        && ["cost-guard-unconfigured", "cost-guard-unavailable"].includes(data.relayReason || "")
      ) {
        const diagnostic = data.costGuardDiagnostic;
        const detail = typeof diagnostic === "string" && /^[a-z0-9-]+$/.test(diagnostic)
          ? `（診斷：${diagnostic}）`
          : "";
        setErrorMessage(`TURN 額度目前無法確認${detail}，已暫停 TURN，通話改用 P2P／STUN。`);
      }

      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        return data.iceServers;
      }
    } catch {
      // Keep calling available even when the TURN credential service is unavailable.
    }

    return [{ urls: ["stun:stun.cloudflare.com:3478"] }];
  }, [requestJson]);

  const setupPeerConnection = useCallback(async (
    call: CallRow,
    caller: boolean,
    stream: MediaStream,
    iceServersPromise: Promise<RTCIceServer[]>
  ) => {
    cleanupPeerConnection();
    isCallerRef.current = caller;
    processedSignalsRef.current.clear();
    pendingIceRef.current = [];

    if (typeof RTCPeerConnection === "undefined") {
      throw new Error("此瀏覽器不支援 App 內語音通話。");
    }

    const iceServers = await resolveIceServersForCall(iceServersPromise);
    localStreamRef.current = stream;
    const pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: "all",
    });
    peerConnectionRef.current = pc;
    activeCallRef.current = call;
    setActiveCall(call);
    setCallState(caller ? "ringing" : "connecting");

    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const json = event.candidate.toJSON();
      void sendSignal(call.id, "ice", json as unknown as Record<string, unknown>).catch(() => undefined);
    };

    pc.ontrack = (event) => {
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = event.streams[0];
        void remoteAudioRef.current.play().catch(() => undefined);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") setCallState("connected");
      if (["failed", "closed"].includes(pc.connectionState)) cleanupPeerConnection();
    };

    if (caller) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal(call.id, "offer", {
        type: offer.type,
        sdp: offer.sdp,
      });

      ringTimeoutRef.current = setTimeout(() => {
        const current = activeCallRef.current;
        if (current?.id === call.id && peerConnectionRef.current?.connectionState !== "connected") {
          void requestJson("/api/communications/calls", {
            method: "POST",
            body: JSON.stringify({ action: "end", callId: call.id }),
          }).catch(() => undefined);
          cleanupPeerConnection();
        }
      }, 45000);
    } else {
      await loadCallSignals(call.id);
    }
  }, [cleanupPeerConnection, loadCallSignals, requestJson, sendSignal]);

  const loadActiveCalls = useCallback(async () => {
    if (!canUse) return;
    try {
      const data = await requestJson("/api/communications/calls");
      const calls = (data?.calls ?? []) as CallRow[];
      const incoming = calls.find(
        (call) => call.status === "ringing" && call.callee_id === session.user.id
      );
      setIncomingCall(incoming ?? null);

      const current = activeCallRef.current;
      if (current) {
        const latest = calls.find((call) => call.id === current.id);
        if (!latest || ["declined", "ended", "missed"].includes(latest.status)) {
          cleanupPeerConnection();
        } else if (latest.status === "accepted" && isCallerRef.current && callStateRef.current === "ringing") {
          setCallState("connecting");
          setActiveCall(latest);
          activeCallRef.current = latest;
          void loadCallSignals(latest.id);
        }
      }
    } catch {
      // Realtime/poll refresh failures should not block the rest of the app.
    }
  }, [canUse, cleanupPeerConnection, loadCallSignals, requestJson, session.user.id]);

  useEffect(() => {
    if (!canUse) return;
    const initialRefreshTimer = window.setTimeout(() => {
      void loadActiveCalls();
    }, 0);

    const supabase = getSupabaseBrowserClient();
    const userId = session.user.id;
    const channel = supabase
      .channel(`communication-user-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "communication_messages",
          filter: `recipient_id=eq.${userId}`,
        },
        (payload) => handleRealtimeMessage(
          payload.new as Record<string, unknown>,
          "INSERT"
        )
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "communication_messages",
          filter: `recipient_id=eq.${userId}`,
        },
        (payload) => handleRealtimeMessage(
          payload.new as Record<string, unknown>,
          "UPDATE"
        )
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "communication_messages",
          filter: `sender_id=eq.${userId}`,
        },
        (payload) => handleRealtimeMessage(
          payload.new as Record<string, unknown>,
          "UPDATE"
        )
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "communication_calls",
          filter: `caller_id=eq.${userId}`,
        },
        () => void loadActiveCalls()
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "communication_calls",
          filter: `callee_id=eq.${userId}`,
        },
        () => void loadActiveCalls()
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          void loadPeers();
          const peerId = selectedPeerIdRef.current;
          if (openRef.current && peerId) void loadMessages(peerId, false, false);
        }
      });

    return () => {
      window.clearTimeout(initialRefreshTimer);
      void supabase.removeChannel(channel);
    };
  }, [canUse, handleRealtimeMessage, loadActiveCalls, loadMessages, loadPeers, session.user.id]);

  useEffect(() => {
    if (!canUse) return;

    const supabase = getSupabaseBrowserClient();
    let disposed = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    void requestJson("/api/communications/broadcast-topic")
      .then((data) => {
        if (disposed || typeof data?.topic !== "string" || !data.topic) return;

        channel = supabase
          .channel(data.topic)
          .on(
            "broadcast",
            { event: "message-insert" },
            (event) => {
              const row = (
                event && typeof event === "object" && "payload" in event
                  ? event.payload
                  : event
              ) as Record<string, unknown>;
              handleRealtimeMessage(row, "INSERT");
            }
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") {
              const peerId = selectedPeerIdRef.current;
              if (openRef.current && peerId) void loadMessages(peerId, false, false);
              void loadPeers();
            }
          });
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [canUse, handleRealtimeMessage, loadMessages, loadPeers, requestJson]);

  // Reconcile after the page returns online/foreground; iOS can suspend sockets.
  useEffect(() => {
    if (!canUse) return;
    const syncVisible = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      void loadPeers();
      const peerId = selectedPeerIdRef.current;
      if (openRef.current && peerId) void loadMessages(peerId, true, false);
    };
    window.addEventListener("online", syncVisible);
    document.addEventListener("visibilitychange", syncVisible);
    return () => {
      window.removeEventListener("online", syncVisible);
      document.removeEventListener("visibilitychange", syncVisible);
    };
  }, [canUse, loadMessages, loadPeers]);

  const signalCallId = activeCall?.id ?? "";

  useEffect(() => {
    if (!canUse || !signalCallId) return;

    const supabase = getSupabaseBrowserClient();
    const channel = supabase
      .channel(`communication-call-signals-${signalCallId}-${session.user.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "communication_call_signals",
          filter: `call_id=eq.${signalCallId}`,
        },
        (payload) => void processSignal(payload.new as CallSignal)
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [canUse, processSignal, session.user.id, signalCallId]);

  useEffect(() => () => cleanupPeerConnection(), [cleanupPeerConnection]);

  const persistTextMessage = async (message: ChatMessage) => {
    const id = message.id;
    pendingMessagesRef.current.set(id, { ...message, deliveryStatus: "sending" });
    if (selectedPeerIdRef.current === message.recipientId) {
      setMessages((current) => upsertMessage(current, { ...message, deliveryStatus: "sending" }));
    }
    try {
      const data = await requestJson("/api/communications/messages", {
        method: "POST",
        body: JSON.stringify({
          peerId: message.recipientId,
          body: message.body,
          clientMessageId: id,
        }),
      });
      const saved = data?.message as ChatMessage | undefined;
      if (!saved?.id) throw new Error("伺服器未確認訊息已儲存。");
      pendingMessagesRef.current.delete(id);
      if (selectedPeerIdRef.current === message.recipientId) {
        setMessages((current) => upsertMessage(
          current.filter((item) => item.id !== id),
          { ...saved, deliveryStatus: "sent" }
        ));
      }
    } catch (error) {
      if (!pendingMessagesRef.current.has(id)) return;
      const failed = { ...message, deliveryStatus: "failed" as const };
      pendingMessagesRef.current.set(id, failed);
      if (selectedPeerIdRef.current === message.recipientId) {
        setMessages((current) => upsertMessage(current, failed));
      }
      setErrorMessage(error instanceof Error ? error.message : "訊息傳送失敗，可按重試。");
    }
  };

  const sendText = async () => {
    const peerId = selectedPeerIdRef.current;
    const body = draft.trim();
    if (!peerId || !body || sending) return;
    if (!globalThis.crypto?.randomUUID) {
      setErrorMessage("此瀏覽器無法安全建立訊息識別碼，請更新後重試。");
      return;
    }
    const now = new Date().toISOString();
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      senderId: session.user.id,
      recipientId: peerId,
      messageType: "text",
      body,
      attachmentName: "",
      attachmentMime: "",
      attachmentSize: 0,
      attachmentUrl: "",
      editedAt: null,
      retractedAt: null,
      readAt: null,
      createdAt: now,
      deliveryStatus: "sending",
    };
    setDraft("");
    setSending(true);
    setErrorMessage("");
    try {
      await persistTextMessage(message);
    } finally {
      setSending(false);
    }
  };

  const retryMessage = (message: ChatMessage) => {
    if (message.senderId !== session.user.id || message.deliveryStatus !== "failed") return;
    setErrorMessage("");
    void persistTextMessage(message);
  };

  const editMessage = async (message: ChatMessage) => {
    if (message.messageType !== "text" || message.retractedAt) return;
    const next = window.prompt("修改訊息", message.body);
    if (next == null || !next.trim() || next.trim() === message.body) return;
    try {
      await requestJson("/api/communications/messages", {
        method: "PATCH",
        body: JSON.stringify({ action: "edit", messageId: message.id, body: next }),
      });
      await loadMessages(selectedPeerId, false);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "修改訊息失敗。");
    }
  };

  const retractMessage = async (message: ChatMessage) => {
    if (message.retractedAt || !window.confirm("確定要收回這則訊息嗎？")) return;
    try {
      await requestJson("/api/communications/messages", {
        method: "PATCH",
        body: JSON.stringify({ action: "retract", messageId: message.id }),
      });
      await loadMessages(selectedPeerId, false);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "收回訊息失敗。");
    }
  };

  const uploadFile = async (file: File): Promise<boolean> => {
    const peerId = selectedPeerIdRef.current;
    if (!peerId || uploading) return false;
    setUploading(true);
    setErrorMessage("");
    try {
      const form = new FormData();
      form.append("peerId", peerId);
      form.append("file", file);
      await requestJson("/api/communications/attachments", {
        method: "POST",
        body: form,
      });
      // Server has persisted the attachment: let the composer close now.
      // Refresh signed image URLs and contact metadata in the background,
      // without making the sender wait for a second network round trip.
      void loadMessages(peerId, false, false);
      void loadPeers();
      return true;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "檔案傳送失敗。");
      return false;
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const startCall = async () => {
    if (!selectedPeer || activeCall || preparingCall) return;
    setPreparingCall(true);
    setErrorMessage("");
    const iceServersPromise = loadIceServers();
    let stream: MediaStream | null = null;
    let createdCallId = "";
    try {
      // Request microphone while handling the user's click, before network work.
      stream = await acquireMicrophone();
      const data = await requestJson("/api/communications/calls", {
        method: "POST",
        body: JSON.stringify({ action: "start", peerId: selectedPeer.id }),
      });
      const call = data.call as CallRow;
      createdCallId = call.id;
      await setupPeerConnection(call, true, stream, iceServersPromise);
      stream = null;
    } catch (error) {
      stopVoiceCaptureStream(stream);
      if (createdCallId) {
        void requestJson("/api/communications/calls", {
          method: "POST",
          body: JSON.stringify({ action: "end", callId: createdCallId }),
        }).catch(() => undefined);
      }
      cleanupPeerConnection();
      setErrorMessage(error instanceof Error ? error.message : "無法開始通話。");
    } finally {
      setPreparingCall(false);
    }
  };

  const acceptCall = async () => {
    if (!incomingCall || preparingCall) return;
    setPreparingCall(true);
    setErrorMessage("");
    const call = incomingCall;
    const iceServersPromise = loadIceServers();
    let stream: MediaStream | null = null;
    stopRingtone();
    try {
      // Ask for microphone before marking the call accepted on the server.
      stream = await acquireMicrophone();
      const data = await requestJson("/api/communications/calls", {
        method: "POST",
        body: JSON.stringify({ action: "accept", callId: call.id }),
      });
      setIncomingCall(null);
      setOpen(true);
      setSelectedPeerId(call.caller_id);
      await setupPeerConnection(data.call as CallRow, false, stream, iceServersPromise);
      stream = null;
    } catch (error) {
      stopVoiceCaptureStream(stream);
      cleanupPeerConnection();
      setErrorMessage(error instanceof Error ? error.message : "無法接聽通話。");
      void loadActiveCalls();
    } finally {
      setPreparingCall(false);
    }
  };

  const declineCall = async () => {
    if (!incomingCall) return;
    const callId = incomingCall.id;
    stopRingtone();
    setIncomingCall(null);
    await requestJson("/api/communications/calls", {
      method: "POST",
      body: JSON.stringify({ action: "decline", callId }),
    }).catch(() => undefined);
  };

  const endCall = async () => {
    const call = activeCallRef.current;
    if (call) {
      await requestJson("/api/communications/calls", {
        method: "POST",
        body: JSON.stringify({ action: "end", callId: call.id }),
      }).catch(() => undefined);
    }
    cleanupPeerConnection();
  };

  const toggleMute = () => {
    const next = !muted;
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
    setMuted(next);
  };

  if (!canUse) return null;

  const incomingPeer = incomingCall
    ? peers.find((peer) => peer.id === incomingCall.caller_id) ?? null
    : null;
  const callPeerId = activeCall
    ? (activeCall.caller_id === session.user.id ? activeCall.callee_id : activeCall.caller_id)
    : "";
  const callPeer = peers.find((peer) => peer.id === callPeerId) ?? selectedPeer;

  return (
    <>
      <audio ref={remoteAudioRef} autoPlay playsInline />
      <audio ref={ringtoneAudioRef} loop playsInline preload="auto" />

      <button
        type="button"
        onClick={() => {
          setOpen((value) => !value);
          setErrorMessage("");
          if (!open) void loadPeers();
        }}
        aria-label="訊息"
        className="fixed bottom-24 right-4 z-[70] flex h-14 w-14 items-center justify-center rounded-full bg-[#6D55A3] text-white shadow-xl shadow-[#6D55A3]/30 active:scale-95"
      >
        <MessageCircle className="h-6 w-6" />
        {totalUnread > 0 && (
          <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-[#F25D6B] px-1.5 py-0.5 text-[10px] font-black text-white">
            {totalUnread > 99 ? "99+" : totalUnread}
          </span>
        )}
      </button>

      {open && (
        <div
          className="fixed bottom-[9.5rem] right-3 z-[75] flex h-[min(72dvh,620px)] max-h-[calc(100dvh-10.5rem)] w-[calc(100vw-1.5rem)] max-w-[420px] flex-col overflow-hidden rounded-[28px] border border-[#E6EAF0] bg-white shadow-2xl"
          style={selectedPeer && chatKeyboardBounds ? {
            top: chatKeyboardBounds.top,
            left: chatKeyboardBounds.left,
            bottom: "auto",
            right: "auto",
            height: chatKeyboardBounds.height,
            maxHeight: chatKeyboardBounds.height,
            width: chatKeyboardBounds.width,
          } : undefined}
        >
          <div className="flex items-center gap-3 border-b border-[#E6EAF0] bg-[#FFF9F3] px-4 py-3">
            {selectedPeer && (
              <button type="button" onClick={() => { selectedPeerIdRef.current = ""; setSelectedPeerId(""); }} className="rounded-full p-2 text-[#6D55A3]">
                <ArrowLeft className="h-5 w-5" />
              </button>
            )}
            {selectedPeer ? (
              <>
                <SystemAvatar config={selectedPeer.avatarConfig} displayName={selectedPeer.displayName} size={42} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-black text-[#1F2937]">{selectedPeer.displayName}</div>
                  <div className="text-[11px] font-bold text-[#7B7B74]">私人對話</div>
                </div>
                <button
                  type="button"
                  onClick={() => void startCall()}
                  disabled={Boolean(activeCall) || preparingCall}
                  aria-label="語音通話"
                  className="rounded-full bg-[#F3EEFF] p-2.5 text-[#6D55A3] disabled:opacity-40"
                >
                  <Phone className="h-5 w-5" />
                </button>
              </>
            ) : (
              <div className="flex-1">
                <div className="text-base font-black text-[#1F2937]">訊息</div>
                <div className="text-[11px] font-bold text-[#7B7B74]">不受崇拜時段限制</div>
              </div>
            )}
            <button type="button" onClick={testRingtone} aria-label="測試並啟用來電鈴聲" title="測試鈴聲" className="rounded-full p-2 text-[#6D55A3]">
              <Volume2 className="h-5 w-5" />
            </button>
            <button type="button" onClick={() => setOpen(false)} aria-label="關閉訊息" className="rounded-full p-2 text-[#7B7B74]">
              <X className="h-5 w-5" />
            </button>
          </div>

          {errorMessage && (
            <div className="border-b border-[#F25D6B]/15 bg-[#FFF2F4] px-4 py-2 text-xs font-bold text-[#D73A49]">
              {errorMessage}
            </div>
          )}

          {!selectedPeer ? (
            <div className="flex-1 overflow-y-auto p-3">
              {loadingPeers ? (
                <div className="flex h-full items-center justify-center text-[#6D55A3]">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
              ) : peers.length === 0 ? (
                <div className="p-8 text-center text-sm font-bold text-[#7B7B74]">目前沒有可聯絡的帳號。</div>
              ) : (
                <div className="space-y-1.5">
                  {peers.map((peer) => (
                    <button
                      key={peer.id}
                      type="button"
                      onPointerEnter={() => prefetchConversation(peer.id)}
                      onPointerDown={() => prefetchConversation(peer.id)}
                      onClick={() => openConversation(peer.id)}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left hover:bg-[#FFF9F3]"
                    >
                      <span className="relative inline-flex shrink-0">
                        <SystemAvatar config={peer.avatarConfig} displayName={peer.displayName} size={46} />
                        {presence?.[peer.id] === "serving" ? (
                          <svg
                            role="img"
                            aria-label={presenceLabel("serving")}
                            viewBox="0 0 18 18"
                            className="absolute -bottom-0.5 -right-0.5 h-4 w-4 overflow-visible"
                          >
                            <title>{presenceLabel("serving")}</title>
                            <path d="m3 9 4 4 8-9" fill="none" stroke="white" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
                            <path d="m3 9 4 4 8-9" fill="none" stroke="#00B8B8" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        ) : (
                          <span
                            role="img"
                            aria-label={presenceLabel(presence?.[peer.id])}
                            title={presenceLabel(presence?.[peer.id])}
                            className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white ${presence?.[peer.id] === "online" ? "bg-[#00B8B8]" : presence?.[peer.id] === "offline" ? "bg-[#F25D6B]" : "bg-[#7A7A73]"}`}
                          />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-black text-[#1F2937]">{peer.displayName}</div>
                        <div className="truncate text-xs font-medium text-[#7B7B74]">私人對話</div>
                      </div>
                      {peer.unreadCount > 0 && (
                        <span className="min-w-6 rounded-full bg-[#F25D6B] px-2 py-1 text-center text-[10px] font-black text-white">
                          {peer.unreadCount}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              <div ref={chatScrollRef} className="min-h-0 flex-1 overflow-y-auto bg-[#FFF9F3]/60 px-3 py-4">
                {loadingMessages ? (
                  <div className="flex h-full items-center justify-center text-[#6D55A3]">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="py-12 text-center text-xs font-bold text-[#7B7B74]">還沒有訊息，可以直接開始對話。</div>
                ) : (
                  <div className="space-y-3">
                    {messages.map((message) => {
                      const mine = message.senderId === session.user.id;
                      return (
                        <div key={message.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                          <div className="max-w-[82%]">
                            <div className={`rounded-2xl px-3.5 py-2.5 text-sm leading-6 ${mine ? "rounded-br-md bg-[#6D55A3] text-white" : "rounded-bl-md border border-[#E6EAF0] bg-white text-[#1F2937]"}`}>
                              {message.retractedAt ? (
                                <span className="italic opacity-70">此訊息已收回</span>
                              ) : message.messageType === "text" ? (
                                <div className="whitespace-pre-wrap break-words">{renderLinkedText(message.body)}</div>
                              ) : message.attachmentMime.startsWith("audio/") ? (
                                <div className="min-w-[210px]">
                                  <div className="mb-2 flex items-center gap-1.5 text-xs font-bold">
                                    <Mic className="h-4 w-4" /> 語音留言
                                  </div>
                                  {message.attachmentUrl ? (
                                    <audio controls preload="none" src={message.attachmentUrl} className="w-full max-w-[250px]" onError={() => {
                                      if (refreshedAudioIdsRef.current.has(message.id)) return;
                                      refreshedAudioIdsRef.current.add(message.id);
                                      void loadMessages(selectedPeerIdRef.current, false, false);
                                    }} />
                                  ) : <span className="text-xs text-[#7B7B74]">載入語音中…</span>}
                                </div>
                              ) : message.messageType === "image" ? (
                                <a href={message.attachmentUrl} target="_blank" rel="noreferrer noopener" className="block">
                                  {/* Signed attachment URLs are dynamic and intentionally rendered without Next Image optimization. */}
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={message.attachmentUrl} alt={message.attachmentName === "手寫留言.png" ? "手繪留言" : message.attachmentName || "聊天圖片"} className="max-h-52 rounded-xl object-contain" />
                                  {message.attachmentName !== "手寫留言.png" && (
                                    <div className="mt-1 break-all text-[11px] font-bold">{message.attachmentName}</div>
                                  )}
                                </a>
                              ) : (
                                <a href={message.attachmentUrl} target="_blank" rel="noreferrer noopener" className="flex items-center gap-2">
                                  <FileText className="h-5 w-5 shrink-0" />
                                  <div className="min-w-0">
                                    <div className="break-all text-xs font-black">{message.attachmentName}</div>
                                    <div className="text-[10px] opacity-70">{formatFileSize(message.attachmentSize)}</div>
                                  </div>
                                </a>
                              )}
                            </div>
                            <div className={`mt-1 flex items-center gap-2 px-1 text-[10px] font-medium text-[#7B7B74] ${mine ? "justify-end" : "justify-start"}`}>
                              <span>{formatTime(message.createdAt)}</span>
                              {message.editedAt && !message.retractedAt && <span>已編輯</span>}
                              {mine && !message.retractedAt && (
                                <span className={message.deliveryStatus === "failed" ? "text-[#D73A49]" : ""}>
                                  {message.deliveryStatus === "sending" ? "傳送中…"
                                    : message.deliveryStatus === "failed" ? "傳送失敗"
                                      : message.readAt ? "已讀" : "已送出"}
                                </span>
                              )}
                              {mine && message.deliveryStatus === "failed" && (
                                <button type="button" onClick={() => retryMessage(message)} className="font-bold text-[#D73A49]" aria-label="重試傳送">
                                  重試
                                </button>
                              )}
                              {mine && !message.retractedAt && message.deliveryStatus !== "sending" && message.deliveryStatus !== "failed" && (
                                <>
                                  {message.messageType === "text" && (
                                    <button type="button" onClick={() => void editMessage(message)} className="font-bold text-[#6D55A3]">編輯</button>
                                  )}
                                  <button type="button" onClick={() => void retractMessage(message)} className="font-bold text-[#F25D6B]">收回</button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              <div className="shrink-0 border-t border-[#E6EAF0] bg-white p-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,text/plain"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void uploadFile(file);
                  }}
                />
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    aria-label="上傳照片或檔案"
                    className="mb-0.5 rounded-full p-2.5 text-[#6D55A3] disabled:opacity-50"
                  >
                    {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Paperclip className="h-5 w-5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setComposerMode("voice")}
                    disabled={uploading}
                    aria-label="錄製語音留言"
                    title="語音留言"
                    className="mb-0.5 rounded-full p-2 text-[#6D55A3] disabled:opacity-40"
                  >
                    <Mic className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setComposerMode("handwriting")}
                    disabled={uploading}
                    aria-label="手寫留言"
                    title="手寫留言"
                    className="mb-0.5 rounded-full p-2 text-[#6D55A3] disabled:opacity-40"
                  >
                    <Pencil className="h-5 w-5" />
                  </button>
                  <textarea
                    ref={chatInputRef}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void sendText();
                      }
                    }}
                    rows={1}
                    placeholder="輸入訊息…"
                    className="max-h-28 min-h-11 min-w-0 flex-1 resize-none rounded-2xl border border-[#D9DEE7] px-3 py-2.5 text-base outline-none focus:border-[#6D55A3]"
                  />
                  <button
                    type="button"
                    onClick={() => void sendText()}
                    disabled={sending || !draft.trim()}
                    aria-label="傳送訊息"
                    className="mb-0.5 rounded-full bg-[#6D55A3] p-2.5 text-white disabled:opacity-40"
                  >
                    {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
                  </button>
                </div>
                <div className="mt-1 px-2 text-[10px] font-medium text-[#7B7B74]">語音留言最多 60 秒／4MB；手繪直接顯示在聊天中；其他附件最多 10MB</div>
              </div>
            </>
          )}
        </div>
      )}

      {composerMode === "voice" && (
        <MessageVoiceRecorder onClose={() => setComposerMode(null)} onSend={uploadFile} />
      )}
      {composerMode === "handwriting" && (
        <HandwritingComposer onClose={() => setComposerMode(null)} onSend={uploadFile} />
      )}

      {incomingCall && (
        <div className="fixed inset-x-3 top-20 z-[90] mx-auto max-w-sm rounded-[28px] border border-[#E6EAF0] bg-white p-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <SystemAvatar config={incomingPeer?.avatarConfig} displayName={incomingPeer?.displayName} size={58} />
            <div className="flex-1">
              <div className="text-base font-black text-[#1F2937]">{incomingPeer?.displayName || "管理員／總招"}</div>
              <div className="mt-1 text-xs font-bold text-[#7B7B74]">App 內語音來電</div>
            </div>
          </div>
          {ringtoneBlocked && (
            <button type="button" onClick={testRingtone} className="mt-3 w-full rounded-xl bg-[#F3EEFF] px-3 py-2 text-xs font-bold text-[#6D55A3]">
              瀏覽器阻擋自動鈴聲，點此播放
            </button>
          )}
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button type="button" onClick={() => void declineCall()} className="flex items-center justify-center gap-2 rounded-2xl bg-[#FFF2F4] py-3 font-black text-[#D73A49]">
              <PhoneOff className="h-5 w-5" /> 拒接
            </button>
            <button type="button" onClick={() => void acceptCall()} disabled={preparingCall} className="flex items-center justify-center gap-2 rounded-2xl bg-[#008A7A] py-3 font-black text-white">
              <Phone className="h-5 w-5" /> 接聽
            </button>
          </div>
        </div>
      )}

      {activeCall && (
        <div className="fixed inset-x-3 bottom-24 z-[95] mx-auto max-w-sm rounded-[28px] bg-[#1F2937] p-5 text-white shadow-2xl">
          <div className="flex items-center gap-3">
            <SystemAvatar config={callPeer?.avatarConfig} displayName={callPeer?.displayName} size={58} />
            <div className="flex-1">
              <div className="text-base font-black">{callPeer?.displayName || "通話中"}</div>
              <div className="mt-1 text-xs font-bold text-white/70">
                {callState === "ringing" ? "撥號中…" : callState === "connected" ? "通話中" : "正在連線…"}
              </div>
            </div>
          </div>
          <div className="mt-5 flex justify-center gap-4">
            <button type="button" onClick={toggleMute} className="flex h-12 w-12 items-center justify-center rounded-full bg-white/15" aria-label={muted ? "開啟麥克風" : "靜音"}>
              {muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
            </button>
            <button type="button" onClick={() => void endCall()} className="flex h-12 w-12 items-center justify-center rounded-full bg-[#D73A49]" aria-label="掛斷">
              <PhoneOff className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
