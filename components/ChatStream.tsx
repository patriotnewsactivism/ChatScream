import React, { useState, useEffect, useRef, useMemo } from 'react';
import { generateChatResponse, moderateMessage } from '../services/claudeService';
import { AggregatedMessage, type ChatPlatform } from '../services/chatAggregator';
import type { BlockedUser, ReplyResult } from '../services/unifiedChat';
import {
  MessageSquare,
  Send,
  X,
  Sparkles,
  Eye,
  Trash2,
  Copy,
  Check,
  Pin,
  Reply,
  EyeOff,
  Ban,
  Search,
  Shield,
} from 'lucide-react';

interface ChatMessage {
  id: string;
  type: 'user' | 'ai' | 'broadcast';
  content: string;
  timestamp: Date;
  displayOnStream: boolean;
}

interface ChatStreamProps {
  streamTopic: string;
  isStreaming: boolean;
  onBroadcast: (message: ChatMessage) => void;
  authToken: string | null;
  /** Live platform messages from YouTube / Twitch / Facebook */
  liveMessages?: AggregatedMessage[];
  /** StreamYard-style: tap a live comment to put it on the encoded program. */
  onHighlightComment?: (message: AggregatedMessage) => void;
  highlightedCommentId?: string | null;
  /** Unified-chat moderation (Item 19). All optional so the panel still works standalone. */
  pinnedMessages?: AggregatedMessage[];
  spamFilteredCount?: number;
  blockedUsers?: BlockedUser[];
  replyEligibility?: Partial<Record<ChatPlatform, { canReply: boolean; reason?: string }>>;
  onPinMessage?: (id: string) => void;
  onUnpinMessage?: (id: string) => void;
  onHideMessage?: (id: string) => void;
  onBlockUser?: (platform: ChatPlatform, displayName: string) => void;
  onUnblockUser?: (platform: ChatPlatform, displayName: string) => void;
  onReplyToMessage?: (message: AggregatedMessage, content: string) => Promise<ReplyResult>;
}

/** Platform badge color classes */
const PLATFORM_COLORS: Record<string, string> = {
  youtube: 'bg-red-600/30 text-red-400 border-red-500/30',
  twitch: 'bg-purple-600/30 text-purple-400 border-purple-500/30',
  facebook: 'bg-blue-600/30 text-blue-400 border-blue-500/30',
  local: 'bg-indigo-600/30 text-indigo-300 border-indigo-500/30',
};

const ChatStream: React.FC<ChatStreamProps> = ({
  streamTopic,
  isStreaming,
  onBroadcast,
  authToken,
  liveMessages = [],
  onHighlightComment,
  highlightedCommentId = null,
  pinnedMessages = [],
  spamFilteredCount = 0,
  blockedUsers = [],
  replyEligibility,
  onPinMessage,
  onUnpinMessage,
  onHideMessage,
  onBlockUser,
  onUnblockUser,
  onReplyToMessage,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isExpanded, setIsExpanded] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [platformFilter, setPlatformFilter] = useState<'all' | ChatPlatform>('all');
  const [replyTarget, setReplyTarget] = useState<AggregatedMessage | null>(null);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [isReplying, setIsReplying] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Pinned messages get their own section; keep them out of the main feed.
  const pinnedIds = useMemo(() => new Set(pinnedMessages.map((m) => m.id)), [pinnedMessages]);
  const visibleLiveMessages = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return liveMessages.filter((m) => {
      if (pinnedIds.has(m.id)) return false;
      if (platformFilter !== 'all' && m.platform !== platformFilter) return false;
      if (query && !`${m.displayName} ${m.content}`.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [liveMessages, pinnedIds, searchQuery, platformFilter]);

  const replyTargetEligibility = replyTarget
    ? replyEligibility?.[replyTarget.platform]
    : undefined;

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSend = async () => {
    if (!input.trim()) return;

    const userMessage: ChatMessage = {
      id: Date.now().toString(),
      type: 'user',
      content: input.trim(),
      timestamp: new Date(),
      displayOnStream: false,
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput('');

    if (aiEnabled) {
      if (!authToken) {
        alert('Sign in to use AI chat assistance.');
        return;
      }
      setIsLoading(true);
      try {
        const previousMessages = messages.slice(-5).map((m) => m.content);
        const response = await generateChatResponse(
          input,
          streamTopic,
          previousMessages,
          authToken,
        );

        const aiMessage: ChatMessage = {
          id: (Date.now() + 1).toString(),
          type: 'ai',
          content: response.message,
          timestamp: new Date(),
          displayOnStream: false,
        };

        setMessages((prev) => [...prev, aiMessage]);
      } catch (error) {
        console.error('Failed to generate AI response:', error);
      } finally {
        setIsLoading(false);
      }
    }
  };

  // Reply to one viewer on their own platform (YouTube / Twitch / Facebook).
  // The store refuses the send when that platform has no live connector, and
  // the reason is shown in the panel instead of pretending it went out.
  const handleReplySend = async () => {
    if (!replyTarget || !input.trim() || !onReplyToMessage || isReplying) return;
    setReplyError(null);
    setIsReplying(true);
    try {
      const result = await onReplyToMessage(replyTarget, input.trim());
      if (result.sent) {
        setInput('');
        setReplyTarget(null);
      } else {
        setReplyError(result.reason || 'Reply could not be sent.');
      }
    } finally {
      setIsReplying(false);
    }
  };

  const handleBroadcast = async (message: ChatMessage) => {
    if (!authToken) {
      alert('Sign in to broadcast AI-moderated messages.');
      return;
    }

    const moderation = await moderateMessage(message.content, authToken);

    if (!moderation.isAppropriate) {
      alert(`Message blocked: ${moderation.reason || 'Content policy violation'}`);
      return;
    }

    const broadcastMessage: ChatMessage = {
      ...message,
      id: Date.now().toString(),
      type: 'broadcast',
      displayOnStream: true,
    };

    setMessages((prev) => [...prev, broadcastMessage]);
    onBroadcast(broadcastMessage);
  };

  const handleQuickBroadcast = async () => {
    if (!input.trim()) return;

    const message: ChatMessage = {
      id: Date.now().toString(),
      type: 'broadcast',
      content: input.trim(),
      timestamp: new Date(),
      displayOnStream: true,
    };

    if (!authToken) {
      alert('Sign in to broadcast AI-moderated messages.');
      return;
    }

    const moderation = await moderateMessage(input, authToken);
    if (!moderation.isAppropriate) {
      alert(`Message blocked: ${moderation.reason || 'Content policy violation'}`);
      return;
    }

    setMessages((prev) => [...prev, message]);
    onBroadcast(message);
    setInput('');
  };

  const copyMessage = (content: string, id: string) => {
    navigator.clipboard.writeText(content);
    setCopied(id);
    setTimeout(() => setCopied(null), 2000);
  };

  const clearMessages = () => setMessages([]);

  if (!isExpanded) {
    return (
      <button
        onClick={() => setIsExpanded(true)}
        className="fixed bottom-36 right-3 md:bottom-24 md:right-4 z-40 p-4 bg-gradient-to-r from-purple-600 to-pink-600 rounded-full shadow-xl shadow-purple-600/30 hover:scale-110 transition-all group"
        title="Open live chat"
      >
        <MessageSquare size={24} className="text-white" />
        {liveMessages.length > 0 && (
          <span className="absolute -top-2 -right-2 min-w-5 h-5 px-1 bg-green-500 rounded-full border-2 border-dark-900 text-[9px] font-black text-white flex items-center justify-center">
            {Math.min(99, liveMessages.length)}
          </span>
        )}
        <span className="hidden md:block absolute right-full mr-3 top-1/2 -translate-y-1/2 bg-dark-800 px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity">
          Chat Stream
        </span>
      </button>
    );
  }

  return (
    <div className="fixed left-3 right-3 bottom-36 md:left-auto md:right-4 md:bottom-24 z-40 md:w-80 lg:w-96 bg-dark-800/95 backdrop-blur-xl border border-gray-700 rounded-2xl shadow-2xl flex flex-col max-h-[60vh] md:max-h-[70vh] animate-slide-up">
      <div className="flex items-center justify-between p-4 border-b border-gray-700 bg-gradient-to-r from-purple-900/30 to-pink-900/30 rounded-t-2xl">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-gradient-to-r from-purple-600 to-pink-600 rounded-lg">
            <MessageSquare size={16} className="text-white" />
          </div>
          <span className="font-bold text-white">Chat Stream</span>
          {isStreaming && (
            <span className="px-2 py-0.5 bg-red-500/20 border border-red-500/30 rounded-full text-xs text-red-400 font-medium">
              LIVE
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setAiEnabled(!aiEnabled)}
            className={`p-1.5 rounded-lg transition-colors ${
              aiEnabled ? 'bg-purple-600/30 text-purple-400' : 'text-gray-500 hover:text-gray-300'
            }`}
            title={aiEnabled ? 'AI responses enabled' : 'AI responses disabled'}
          >
            <Sparkles size={16} />
          </button>
          <button
            onClick={clearMessages}
            className="p-1.5 text-gray-500 hover:text-gray-300 rounded-lg transition-colors"
            title="Clear assistant messages"
          >
            <Trash2 size={16} />
          </button>
          <button
            onClick={() => setIsExpanded(false)}
            className="p-1.5 text-gray-500 hover:text-gray-300 rounded-lg transition-colors"
            title="Close chat"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {(liveMessages.length > 0 || pinnedMessages.length > 0) && (
        <div className="border-b border-gray-700/60">
          <div className="px-4 pt-3 pb-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                Live Chat
              </span>
            </div>
            <span className="text-[9px] text-gray-500">Tap a comment to put it on screen</span>
          </div>

          <div className="px-3 pb-2 flex items-center gap-2">
            <div className="relative flex-1">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search chat history…"
                aria-label="Search chat history"
                className="w-full bg-dark-900/50 border border-gray-700 rounded-lg py-1.5 pl-8 pr-2 text-xs text-white placeholder-gray-500 focus:border-purple-500 outline-none"
              />
            </div>
            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value as 'all' | ChatPlatform)}
              aria-label="Filter by platform"
              className="bg-dark-900/50 border border-gray-700 rounded-lg py-1.5 px-2 text-xs text-gray-300 outline-none"
            >
              <option value="all">All platforms</option>
              <option value="youtube">YouTube</option>
              <option value="twitch">Twitch</option>
              <option value="facebook">Facebook</option>
              <option value="local">Local</option>
            </select>
          </div>

          {pinnedMessages.length > 0 && (
            <div className="px-3 pb-2 space-y-1.5">
              <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1">
                <Pin size={11} /> Pinned
              </span>
              {pinnedMessages.map((msg) => (
                <div
                  key={msg.id}
                  className="flex items-start gap-2 text-sm rounded-lg p-2 border border-amber-500/40 bg-amber-500/10"
                >
                  <span
                    className={`shrink-0 mt-0.5 px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase ${PLATFORM_COLORS[msg.platform.toLowerCase()] ?? 'bg-gray-600/30 text-gray-400 border-gray-500/30'}`}
                  >
                    {msg.platform}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold text-gray-200">{msg.displayName}: </span>
                    <span className="text-gray-300 break-words">{msg.content}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onUnpinMessage?.(msg.id)}
                    className="shrink-0 p-1 text-amber-300 hover:text-amber-200 rounded"
                    title="Unpin"
                  >
                    <Pin size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="overflow-y-auto max-h-52 px-3 pb-3 space-y-1.5">
            {visibleLiveMessages.length === 0 && (
              <p className="text-xs text-gray-500 text-center py-3">
                {searchQuery || platformFilter !== 'all'
                  ? 'No messages match the search.'
                  : 'No live messages yet.'}
              </p>
            )}
            {visibleLiveMessages.map((msg) => {
              const platformKey = msg.platform.toLowerCase();
              const colorClass =
                PLATFORM_COLORS[platformKey] ?? 'bg-gray-600/30 text-gray-400 border-gray-500/30';
              const highlighted = highlightedCommentId === msg.id;
              const pinned = pinnedIds.has(msg.id);
              return (
                <div
                  key={msg.id}
                  className={`w-full rounded-lg border transition-all ${
                    highlighted
                      ? 'border-green-400/70 bg-green-500/10 ring-1 ring-green-400/30'
                      : 'border-transparent hover:border-gray-700 hover:bg-gray-900/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onHighlightComment?.(msg)}
                    className="w-full flex items-start gap-2 text-sm text-left p-2 active:scale-[0.99]"
                    title={highlighted ? 'Tap to remove this comment from the stream' : 'Put this comment on stream'}
                  >
                    <span
                      className={`shrink-0 mt-0.5 px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase ${colorClass}`}
                    >
                      {msg.platform}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="font-semibold text-gray-300">{msg.displayName}: </span>
                      <span className="text-gray-400 break-words">{msg.content}</span>
                    </span>
                    <span
                      className={`shrink-0 rounded-md p-1 ${highlighted ? 'bg-green-500/20 text-green-300' : 'text-gray-600'}`}
                    >
                      <Eye size={14} />
                    </span>
                  </button>
                  <div className="flex items-center gap-1 px-2 pb-1.5">
                    <button
                      type="button"
                      onClick={() => (pinned ? onUnpinMessage?.(msg.id) : onPinMessage?.(msg.id))}
                      className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${pinned ? 'text-amber-300 bg-amber-500/10' : 'text-gray-500 hover:text-gray-300'}`}
                      title={pinned ? 'Unpin comment' : 'Pin comment'}
                    >
                      <Pin size={11} /> {pinned ? 'Pinned' : 'Pin'}
                    </button>
                    {onReplyToMessage && (
                      <button
                        type="button"
                        onClick={() => {
                          setReplyTarget(msg);
                          setReplyError(null);
                        }}
                        className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-gray-500 hover:text-gray-300"
                        title="Reply to this viewer on their platform"
                      >
                        <Reply size={11} /> Reply
                      </button>
                    )}
                    {onHideMessage && (
                      <button
                        type="button"
                        onClick={() => onHideMessage(msg.id)}
                        className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-gray-500 hover:text-gray-300"
                        title="Hide this message from the feed"
                      >
                        <EyeOff size={11} /> Hide
                      </button>
                    )}
                    {onBlockUser && (
                      <button
                        type="button"
                        onClick={() => onBlockUser(msg.platform, msg.displayName)}
                        className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-gray-500 hover:text-red-400"
                        title={`Block ${msg.displayName} on ${msg.platform}`}
                      >
                        <Ban size={11} /> Block user
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="px-4 pb-3 flex items-center justify-between gap-2 text-[10px] text-gray-500">
            <span>
              {spamFilteredCount > 0
                ? `${spamFilteredCount} spam message${spamFilteredCount === 1 ? '' : 's'} filtered`
                : 'Spam filter on'}
            </span>
            {blockedUsers.length > 0 && (
              <button
                type="button"
                onClick={() => setShowBlocked((v) => !v)}
                className="flex items-center gap-1 text-gray-400 hover:text-gray-200 font-medium"
              >
                <Shield size={11} /> {blockedUsers.length} blocked user
                {blockedUsers.length === 1 ? '' : 's'}
              </button>
            )}
          </div>

          {showBlocked && blockedUsers.length > 0 && (
            <div className="px-3 pb-3 space-y-1">
              {blockedUsers.map((user) => (
                <div
                  key={`${user.platform}:${user.displayName}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-gray-700 bg-gray-900/40 px-2 py-1.5 text-xs"
                >
                  <span className="text-gray-300">
                    <span className="font-semibold">{user.displayName}</span>
                    <span className="text-gray-500"> · {user.platform}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onUnblockUser?.(user.platform, user.displayName)}
                    className="text-purple-400 hover:text-purple-300 font-medium"
                  >
                    Unblock
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-[150px]">
        {messages.length === 0 ? (
          <div className="text-center text-gray-500 py-8">
            <MessageSquare size={32} className="mx-auto mb-2 opacity-50" />
            <p className="text-sm">Send messages to your stream</p>
            <p className="text-xs mt-1">AI suggestions and host messages appear here.</p>
          </div>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={`group relative ${
                message.type === 'broadcast'
                  ? 'bg-gradient-to-r from-purple-600/20 to-pink-600/20 border border-purple-500/30'
                  : message.type === 'ai'
                    ? 'bg-indigo-600/10 border border-indigo-500/20'
                    : 'bg-gray-800/50 border border-gray-700'
              } rounded-xl p-3`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    {message.type === 'broadcast' && (
                      <span className="text-xs font-bold text-purple-400 uppercase flex items-center gap-1">
                        <Eye size={12} /> On Stream
                      </span>
                    )}
                    {message.type === 'ai' && (
                      <span className="text-xs font-bold text-indigo-400 uppercase flex items-center gap-1">
                        <Sparkles size={12} /> AI Suggestion
                      </span>
                    )}
                    {message.type === 'user' && (
                      <span className="text-xs font-bold text-gray-400 uppercase">You</span>
                    )}
                    <span className="text-xs text-gray-500">
                      {message.timestamp.toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="text-sm text-gray-200">{message.content}</p>
                </div>

                <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                  <button
                    onClick={() => copyMessage(message.content, message.id)}
                    className="p-1 text-gray-500 hover:text-gray-300 rounded"
                    title="Copy"
                  >
                    {copied === message.id ? (
                      <Check size={14} className="text-green-500" />
                    ) : (
                      <Copy size={14} />
                    )}
                  </button>
                  {message.type !== 'broadcast' && isStreaming && (
                    <button
                      onClick={() => handleBroadcast(message)}
                      className="p-1 text-purple-500 hover:text-purple-400 rounded"
                      title="Broadcast to stream"
                    >
                      <Send size={14} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))
        )}

        {isLoading && (
          <div className="flex items-center gap-2 text-gray-400 text-sm">
            <div className="flex gap-1">
              <span className="w-2 h-2 bg-purple-500 rounded-full animate-bounce" />
              <span className="w-2 h-2 bg-purple-500 rounded-full animate-bounce [animation-delay:150ms]" />
              <span className="w-2 h-2 bg-purple-500 rounded-full animate-bounce [animation-delay:300ms]" />
            </div>
            <span>AI is thinking...</span>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      <div className="p-4 border-t border-gray-700">
        {replyTarget && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-purple-500/40 bg-purple-500/10 px-3 py-2">
            <span className="text-xs text-purple-200 truncate">
              Replying to <span className="font-semibold">{replyTarget.displayName}</span>
              <span className="text-purple-300"> · {replyTarget.platform}</span>
              {replyTargetEligibility && !replyTargetEligibility.canReply && (
                <span className="block text-amber-300">
                  {replyTargetEligibility.reason}
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={() => {
                setReplyTarget(null);
                setReplyError(null);
              }}
              className="shrink-0 p-1 text-purple-300 hover:text-white rounded"
              title="Cancel reply"
            >
              <X size={13} />
            </button>
          </div>
        )}
        {replyError && (
          <p className="mb-2 text-xs text-red-400">{replyError}</p>
        )}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (replyTarget) void handleReplySend();
                  else if (e.ctrlKey || e.metaKey) handleQuickBroadcast();
                  else handleSend();
                }
              }}
              placeholder={
                replyTarget ? `Reply to ${replyTarget.displayName} on ${replyTarget.platform}…` : 'Type a message...'
              }
              className="w-full bg-dark-900/50 border border-gray-700 rounded-xl py-2.5 px-4 pr-10 text-white text-sm placeholder-gray-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500 outline-none"
            />
            <button
              onClick={() => (replyTarget ? void handleReplySend() : handleSend())}
              disabled={
                !input.trim() ||
                isReplying ||
                (replyTarget ? replyTargetEligibility?.canReply === false : false)
              }
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-gray-500 hover:text-purple-400 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <Send size={16} />
            </button>
          </div>

          {isStreaming && !replyTarget && (
            <button
              onClick={handleQuickBroadcast}
              disabled={!input.trim()}
              className="p-2.5 bg-gradient-to-r from-purple-600 to-pink-600 rounded-xl text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg shadow-purple-600/30"
              title="Broadcast to stream (Ctrl+Enter)"
            >
              <Eye size={18} />
            </button>
          )}
        </div>

        <p className="mt-2 text-xs text-gray-500 text-center">
          {replyTarget ? (
            <>Reply sends to {replyTarget.platform} chat as the connected channel account</>
          ) : isStreaming ? (
            <>
              Press <kbd className="px-1 py-0.5 bg-gray-700 rounded text-gray-400">Ctrl+Enter</kbd>{' '}
              to broadcast directly
            </>
          ) : (
            <>Start streaming to broadcast messages</>
          )}
        </p>
      </div>
    </div>
  );
};

export default ChatStream;
