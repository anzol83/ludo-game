import { describe, expect, it } from 'vitest';
import { redactAnalyticsEvent, redactUrl } from './analytics.ts';

describe('analytics redaction', () => {
  it('never sends a room code', () => {
    expect(redactUrl('https://playludogame.vercel.app/room/AB12CD')).toBe('https://playludogame.vercel.app/room/[code]');
    expect(redactUrl('https://playludogame.vercel.app/room/ab12cd/')).toBe('https://playludogame.vercel.app/room/[code]/');
  });

  it('drops query strings and fragments', () => {
    expect(redactUrl('https://playludogame.vercel.app/room/AB12CD?invite=1#seat')).toBe('https://playludogame.vercel.app/room/[code]');
    expect(redactUrl('https://playludogame.vercel.app/?utm_source=x')).toBe('https://playludogame.vercel.app/');
  });

  it('leaves other pages alone', () => {
    expect(redactUrl('https://playludogame.vercel.app/play')).toBe('https://playludogame.vercel.app/play');
    expect(redactUrl('https://playludogame.vercel.app/new')).toBe('https://playludogame.vercel.app/new');
  });

  it('redacts both page views and custom events', () => {
    expect(redactAnalyticsEvent({ type: 'pageview', url: 'https://x.app/room/QWERTY' })).toEqual({ type: 'pageview', url: 'https://x.app/room/[code]' });
    expect(redactAnalyticsEvent({ type: 'event', url: 'https://x.app/room/QWERTY?a=b' })).toEqual({ type: 'event', url: 'https://x.app/room/[code]' });
  });
});
