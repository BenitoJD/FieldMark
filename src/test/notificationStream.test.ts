import { afterEach, describe, expect, it } from 'vitest';
import { SseParser, parseSseChunk } from '../hooks/useNotificationStream';
import {
  getNotificationStreamHeaders, getNotificationStreamUrl,
} from '../services/notification.service';

afterEach(() => {
  localStorage.clear();
});

describe('SseParser', () => {
  it('parses a single named event', () => {
    const parser = new SseParser();
    const events = parser.feed('event: ready\ndata: {"unreadCount":3}\n\n');
    expect(events).toEqual([{ event: 'ready', data: '{"unreadCount":3}' }]);
    expect(parser.pending).toBe('');
  });

  it('defaults the event name to message', () => {
    const events = parseSseChunk('data: hello\n\n').events;
    expect(events).toEqual([{ event: 'message', data: 'hello' }]);
  });

  it('joins multi-line data fields and strips one leading space', () => {
    const events = parseSseChunk('event: notification\ndata: line one\ndata: line two\n\n').events;
    expect(events[0]).toEqual({ event: 'notification', data: 'line one\nline two' });
  });

  it('ignores keepalive comments and id/retry fields', () => {
    const parser = new SseParser();
    const events = parser.feed(': keepalive\n\nid: 7\nretry: 1000\nevent: ready\ndata: {}\n\n');
    expect(events).toEqual([{ event: 'ready', data: '{}' }]);
  });

  it('parses several events from one chunk', () => {
    const events = parseSseChunk(
      'event: ready\ndata: {"unreadCount":1}\n\nevent: unread\ndata: {"unreadCount":2}\n\n',
    ).events;
    expect(events.map(event => event.event)).toEqual(['ready', 'unread']);
  });

  it('keeps an incomplete frame in the buffer across chunks', () => {
    const parser = new SseParser();
    expect(parser.feed('event: notif')).toEqual([]);
    expect(parser.feed('ication\ndata: {"a"')).toEqual([]);
    const events = parser.feed(':1}\n\n');
    expect(events).toEqual([{ event: 'notification', data: '{"a":1}' }]);
  });

  it('handles CRLF frames and a CRLF split across chunks', () => {
    const parser = new SseParser();
    expect(parser.feed('event: ready\r\ndata: {"unreadCount":1}\r\n\r\n')).toEqual([
      { event: 'ready', data: '{"unreadCount":1}' },
    ]);
    expect(parser.feed('event: unread\r')).toEqual([]);
    expect(parser.feed('\ndata: {"unreadCount":2}\r\n\r\n')).toEqual([
      { event: 'unread', data: '{"unreadCount":2}' },
    ]);
  });

  it('ignores comment-only frames and empty input', () => {
    expect(parseSseChunk(': keepalive\n\n: keepalive\n\n').events).toEqual([]);
    expect(SseParser.parseFrame('')).toBeNull();
    expect(SseParser.parseFrame(': ping')).toBeNull();
  });

  it('does not lose a trailing event without the final blank line until flush-like feed', () => {
    const parser = new SseParser();
    expect(parser.feed('event: ready\ndata: {}')).toEqual([]);
    expect(parser.pending).toContain('event: ready');
    expect(parser.feed('\n\n')).toEqual([{ event: 'ready', data: '{}' }]);
  });
});

describe('stream URL + headers', () => {
  it('builds an absolute authenticated stream URL', () => {
    expect(getNotificationStreamUrl()).toMatch(/\/api\/notifications\/stream$/);
    expect(getNotificationStreamHeaders()).toEqual({ Accept: 'text/event-stream' });
  });

  it('sends the stored bearer token', () => {
    localStorage.setItem('gw-auth-tokens', JSON.stringify({ accessToken: 'abc123', refreshToken: 'r' }));
    expect(getNotificationStreamHeaders()).toMatchObject({
      Accept: 'text/event-stream',
      Authorization: 'Bearer abc123',
    });
  });
});
