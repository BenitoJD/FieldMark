/**
 * Fetch-based Server-Sent Events reader for live notifications.
 *
 * EventSource cannot send the Authorization header, so the stream is read with
 * fetch + ReadableStream (docs/NOTIFICATIONS.md section 4). The hook owns:
 *  - Authorization header from the stored token pair
 *  - exponential backoff with jitter on disconnects (1s -> 30s)
 *  - visibility pause (abort while hidden, immediate reconnect when visible)
 *  - heartbeat watchdog (server sends a comment every 25s; 55s of silence
 *    means the connection is dead even if the socket appears open)
 *  - auth recovery via the api layer's single-flight refresh
 *  - an explicit "unsupported" status so the provider can fall back to polling
 *    while the server side of the stream is still rolling out.
 *
 * The SSE frame parser is exported separately and has no DOM/network
 * dependencies so it can be unit-tested directly.
 */

import { useEffect, useRef } from 'react';
import { refreshAuthToken } from '../services/api';
import { getNotificationStreamHeaders, getNotificationStreamUrl } from '../services/notification.service';

export interface SseEvent {
  /** SSE event name; defaults to "message" when the server omits it. */
  event: string;
  /** Decoded data payload (multi-line data fields joined with newlines). */
  data: string;
}

export type NotificationStreamStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'unsupported' | 'paused';

/**
 * Incremental SSE parser. Feed decoded text chunks; returns complete events and
 * keeps the trailing partial frame in the buffer.
 */
export class SseParser {
  private buffer = '';

  feed(chunk: string): SseEvent[] {
    this.buffer += chunk;
    // Normalize CRLF (also across chunk boundaries) but leave lone \r alone.
    this.buffer = this.buffer.replace(/\r\n/g, '\n');
    const frames = this.buffer.split('\n\n');
    this.buffer = frames.pop() ?? '';
    const events: SseEvent[] = [];
    for (const frame of frames) {
      const parsed = SseParser.parseFrame(frame);
      if (parsed) events.push(parsed);
    }
    return events;
  }

  /** Remaining incomplete frame (exposed for assertions/tests). */
  get pending(): string {
    return this.buffer;
  }

  reset(): void {
    this.buffer = '';
  }

  static parseFrame(frame: string): SseEvent | null {
    if (!frame.trim()) return null;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
      // Comment line (keepalive) or blank separator line.
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value || 'message';
      else if (field === 'data') dataLines.push(value);
      // "id" and "retry" are intentionally ignored.
    }
    if (dataLines.length === 0 && event === 'message') return null;
    return { event, data: dataLines.join('\n') };
  }
}

/** One-shot parse helper used by tests: complete events + unconsumed rest. */
export const parseSseChunk = (input: string): { events: SseEvent[]; rest: string } => {
  const parser = new SseParser();
  const events = parser.feed(input);
  return { events, rest: parser.pending };
};

export interface UseNotificationStreamOptions {
  /** Only connect for an authenticated user; false keeps the stream idle. */
  enabled: boolean;
  onEvent: (event: SseEvent) => void;
  /** Fired after a successful (re)connection following a drop. */
  onReconnect?: () => void;
  /** Fired the first time a connection opens. */
  onOpen?: () => void;
  onStatusChange?: (status: NotificationStreamStatus) => void;
}

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 55_000;

const backoffDelay = (attempt: number): number => {
  const base = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * Math.pow(2, attempt));
  // +/- 30% jitter so many tabs do not stampede the server after a restart.
  return Math.round(base * (0.7 + Math.random() * 0.6));
};

const isUnsupportedStatus = (status: number): boolean => status === 404 || status === 405 || status === 501;

export function useNotificationStream({
  enabled,
  onEvent,
  onReconnect,
  onOpen,
  onStatusChange,
}: UseNotificationStreamOptions): void {
  const callbacksRef = useRef({ onEvent, onReconnect, onOpen, onStatusChange });
  callbacksRef.current = { onEvent, onReconnect, onOpen, onStatusChange };

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let stopped = false;
    let controller: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;
    let connectedOnce = false;
    let lastDataAt = Date.now();
    let unsupported = false;
    // Each connect() takes a generation. A late settle from an already-aborted
    // attempt (the online handler aborts and reconnects) must neither schedule a
    // second stream nor null out the live controller.
    let generation = 0;

    const setStatus = (status: NotificationStreamStatus) => {
      if (!stopped) callbacksRef.current.onStatusChange?.(status);
    };

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (stopped) return;
      clearTimers();
      const delay = unsupported ? 60_000 : backoffDelay(attempt);
      attempt = Math.min(attempt + 1, 10);
      // Keep "unsupported" visible so the provider's polling fallback stays
      // mounted; flipping it to "reconnecting" made the poller unmount instantly.
      if (!unsupported) setStatus('reconnecting');
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delay);
    };

    const handleEvent = (event: SseEvent) => {
      lastDataAt = Date.now();
      callbacksRef.current.onEvent(event);
    };

    const connect = async (): Promise<void> => {
      if (stopped) return;
      if (typeof document !== 'undefined' && document.hidden) {
        setStatus('paused');
        return;
      }
      const myGeneration = ++generation;
      controller = new AbortController();
      setStatus('connecting');
      lastDataAt = Date.now();

      try {
        const response = await fetch(getNotificationStreamUrl(), {
          method: 'GET',
          headers: getNotificationStreamHeaders(),
          signal: controller.signal,
          cache: 'no-store',
        });

        if (response.status === 401) {
          // The access token may have expired while the tab was idle; the api
          // layer refreshes single-flight and we retry with the new token.
          const refreshed = await refreshAuthToken();
          if (!refreshed) {
            unsupported = false;
            scheduleReconnect();
            return;
          }
          scheduleReconnect();
          return;
        }

        if (isUnsupportedStatus(response.status)) {
          // The stream route is not deployed yet (or is disabled): tell the
          // provider so it can poll, and retry slowly in case it comes back.
          unsupported = true;
          setStatus('unsupported');
          scheduleReconnect();
          return;
        }

        if (!response.ok || !response.body) {
          throw new Error('Notification stream HTTP ' + response.status);
        }

        unsupported = false;
        attempt = 0;
        setStatus('open');
        lastDataAt = Date.now();
        if (!connectedOnce) {
          connectedOnce = true;
          callbacksRef.current.onOpen?.();
        } else {
          callbacksRef.current.onReconnect?.();
        }

        heartbeatTimer = setInterval(() => {
          if (Date.now() - lastDataAt > HEARTBEAT_TIMEOUT_MS) {
            controller?.abort();
          }
        }, 15_000);

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseParser();

        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          lastDataAt = Date.now();
          const text = decoder.decode(value, { stream: true });
          if (!text) continue;
          for (const event of parser.feed(text)) handleEvent(event);
        }
        throw new Error('Notification stream closed');
      } catch (error) {
        if (stopped || myGeneration !== generation) return;
        if ((error as any)?.name === 'AbortError') {
          // Visibility pause or heartbeat watchdog: visibility handler decides
          // whether to reconnect now; the watchdog simply retries.
          if (typeof document !== 'undefined' && document.hidden) {
            setStatus('paused');
            return;
          }
        }
        scheduleReconnect();
      } finally {
        if (myGeneration === generation) {
          if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
          controller = null;
        }
      }
    };

    const abortCurrent = () => {
      try {
        controller?.abort();
      } catch {
        /* already closed */
      }
    };

    const onVisibilityChange = () => {
      if (stopped) return;
      if (document.hidden) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        abortCurrent();
        setStatus('paused');
      } else {
        attempt = 0;
        if (!reconnectTimer) {
          abortCurrent();
          void connect();
        }
      }
    };

    const onOnline = () => {
      if (stopped || (typeof document !== 'undefined' && document.hidden)) return;
      attempt = 0;
      abortCurrent();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      void connect();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    void connect();

    return () => {
      stopped = true;
      clearTimers();
      abortCurrent();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
      callbacksRef.current.onStatusChange?.('idle');
    };
  }, [enabled]);
}
