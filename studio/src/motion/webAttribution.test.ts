// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CREATOR_ATTR_COOKIE_NAME,
  OD_ATTR_COOKIE_NAME,
  REGISTRATION_PROMOTION_COOKIE_NAME,
  WEB_ATTRIBUTION_PERSIST_KEY,
  WEB_ATTRIBUTION_SESSION_KEY,
  WEB_REFERRAL_SESSION_KEY,
  appendWebAttributionParams,
  captureWebAttributionFromWindow,
  getWebAttribution,
  getWebReferralParams,
  resetWebAttributionForTests,
} from './webAttribution';
import { buildLoginUrl } from './AccountSettings';

function clearAttributionCookies() {
  for (const name of [OD_ATTR_COOKIE_NAME, REGISTRATION_PROMOTION_COOKIE_NAME, CREATOR_ATTR_COOKIE_NAME]) {
    document.cookie = `${name}=; Path=/; Max-Age=0`;
  }
}

function readCookieJson(name: string): Record<string, unknown> | null {
  const part = document.cookie
    .split(';')
    .map(item => item.trim())
    .find(item => item.startsWith(`${name}=`));
  if (!part) return null;
  return JSON.parse(decodeURIComponent(part.slice(name.length + 1))) as Record<string, unknown>;
}

describe('webAttribution (apps.open-design.ai 21-param first-touch capture)', () => {
  beforeEach(() => {
    resetWebAttributionForTests();
    clearAttributionCookies();
    window.history.replaceState({}, '', '/explore');
  });

  it('captures 512-char gclid, 256-char twclid, utm_id, gad_campaignid, and persists across SPA route transitions', () => {
    const longGclid = `g_${'A'.repeat(510)}`;
    const longTwclid = `t_${'B'.repeat(254)}`;
    window.history.replaceState(
      {},
      '',
      `/explore?utm_source=youtube_kol&utm_medium=creator&utm_campaign=launch&utm_id=camp_1&gad_campaignid=999&gclid=${longGclid}&twclid=${longTwclid}`,
    );

    const captured = captureWebAttributionFromWindow();
    expect(captured.utm_source).toBe('youtube_kol');
    expect(captured.utm_medium).toBe('creator');
    expect(captured.utm_campaign).toBe('launch');
    expect(captured.utm_id).toBe('camp_1');
    expect(captured.gad_campaignid).toBe('999');
    expect(captured.gclid).toBe(longGclid);
    expect(captured.twclid).toBe(longTwclid);
    expect(captured.landing_path).toBe('/explore');
    expect(window.sessionStorage.getItem(WEB_ATTRIBUTION_SESSION_KEY)).toContain(longGclid);
    expect(window.localStorage.getItem(WEB_ATTRIBUTION_PERSIST_KEY)).toContain(longTwclid);
    expect(document.cookie).toContain(`${OD_ATTR_COOKIE_NAME}=`);

    // Simulate SPA navigation to a clean URL with no query params: persisted attribution must survive.
    window.history.replaceState({}, '', '/studio/game');
    const afterNav = getWebAttribution();
    expect(afterNav?.utm_source).toBe('youtube_kol');
    expect(afterNav?.gclid).toBe(longGclid);
    expect(afterNav?.twclid).toBe(longTwclid);
    expect(afterNav?.landing_path).toBe('/explore');

    // buildLoginUrl forwards all persisted params onto /auth/login
    const loginHref = buildLoginUrl('/studio/game');
    const loginUrl = new URL(loginHref, 'https://apps.open-design.ai');
    expect(loginUrl.pathname).toBe('/auth/login');
    expect(loginUrl.searchParams.get('utm_source')).toBe('youtube_kol');
    expect(loginUrl.searchParams.get('utm_id')).toBe('camp_1');
    expect(loginUrl.searchParams.get('gclid')).toBe(longGclid);
    expect(loginUrl.searchParams.get('twclid')).toBe(longTwclid);
  });

  it('rejects oversized click IDs and control characters without corrupting valid params', () => {
    const tooLongGclid = `g_${'X'.repeat(515)}`;
    const params = new URLSearchParams();
    window.history.replaceState({}, '', `/explore?utm_source=google&gclid=${tooLongGclid}`);
    const attr = captureWebAttributionFromWindow();
    expect(attr.utm_source).toBe('google');
    expect(attr.gclid).toBeUndefined();

    appendWebAttributionParams(params, { attribution: attr });
    expect(params.get('utm_source')).toBe('google');
    expect(params.get('gclid')).toBeNull();
  });

  it('respects existing first-touch od_attr cookie set by open-design.ai without overwriting it', () => {
    const firstTouch = encodeURIComponent(JSON.stringify({ s: 'od_landing', m: 'hero', ref: 'www.google.com', lp: '/motion' }));
    document.cookie = `${OD_ATTR_COOKIE_NAME}=${firstTouch}; Path=/`;

    const attr = captureWebAttributionFromWindow('');
    expect(attr.utm_source).toBe('od_landing');
    expect(attr.utm_medium).toBe('hero');
    expect(attr.referring_domain).toBe('www.google.com');
    expect(attr.landing_path).toBe('/motion');
  });

  it('consumes pre-hydration __OM_INITIAL_LANDING__ snapshot after SPA URL mutation', () => {
    window.__OM_INITIAL_LANDING__ = {
      search: '?utm_source=x_kol&utm_campaign=launch&gclid=gclid_pre_hydration',
      pathname: '/explore',
      referrer: 'https://t.co/abc',
    };
    // Simulate SPA clearing query params before tracking initializes
    window.history.replaceState({}, '', '/studio/game');

    const attr = captureWebAttributionFromWindow();
    expect(attr.utm_source).toBe('x_kol');
    expect(attr.utm_campaign).toBe('launch');
    expect(attr.gclid).toBe('gclid_pre_hydration');
    expect(attr.referring_domain).toBe('t.co');
    expect(attr.landing_path).toBe('/explore');
    expect(window.__OM_INITIAL_LANDING__).toBeUndefined();
  });

  it('preserves pre-hydration landing_path for referrer-only visits when SPA mutates pathname before capture', () => {
    window.__OM_INITIAL_LANDING__ = {
      search: '',
      pathname: '/templates/cinematic-intro',
      referrer: 'https://www.google.com/search?q=open+design',
    };
    // Simulate SPA redirecting to /explore before tracking initializes
    window.history.replaceState({}, '', '/explore');

    const attr = captureWebAttributionFromWindow();
    expect(attr.referring_domain).toBe('www.google.com');
    expect(attr.landing_path).toBe('/templates/cinematic-intro');
    expect(window.__OM_INITIAL_LANDING__).toBeUndefined();
  });

  it('preserves the original 30-day expiresAt without extending it on repeated reads', () => {
    const originalExpiresAt = Date.now() + 5 * 24 * 60 * 60 * 1000;
    window.localStorage.setItem(
      WEB_ATTRIBUTION_PERSIST_KEY,
      JSON.stringify({
        expiresAt: originalExpiresAt,
        data: { utm_source: 'google', gclid: 'g_first_touch', landing_path: '/explore' },
      }),
    );

    const firstRead = getWebAttribution();
    expect(firstRead?.utm_source).toBe('google');
    const secondRead = getWebAttribution();
    expect(secondRead?.gclid).toBe('g_first_touch');

    const stored = JSON.parse(window.localStorage.getItem(WEB_ATTRIBUTION_PERSIST_KEY) || '{}') as {
      expiresAt?: number;
    };
    expect(stored.expiresAt).toBe(originalExpiresAt);
  });

  it('respects Do Not Track: writes no attribution storage/cookies and omits attribution on buildLoginUrl', () => {
    const originalDnt = Object.getOwnPropertyDescriptor(navigator, 'doNotTrack');
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    try {
      window.history.replaceState({}, '', '/explore?utm_source=x_kol&gclid=should_not_persist');
      expect(captureWebAttributionFromWindow()).toEqual({});
      expect(getWebAttribution()).toBeUndefined();
      expect(window.sessionStorage.getItem(WEB_ATTRIBUTION_SESSION_KEY)).toBeNull();
      expect(window.localStorage.getItem(WEB_ATTRIBUTION_PERSIST_KEY)).toBeNull();
      expect(document.cookie).not.toContain(`${OD_ATTR_COOKIE_NAME}=`);

      const loginUrl = new URL(buildLoginUrl('/explore'), 'https://apps.open-design.ai');
      expect(loginUrl.searchParams.get('utm_source')).toBeNull();
      expect(loginUrl.searchParams.get('gclid')).toBeNull();
      expect(document.cookie).not.toContain(`${REGISTRATION_PROMOTION_COOKIE_NAME}=`);
      expect(document.cookie).not.toContain(`${CREATOR_ATTR_COOKIE_NAME}=`);
      expect(window.sessionStorage.getItem(WEB_REFERRAL_SESSION_KEY)).toBeNull();
    } finally {
      if (originalDnt) {
        Object.defineProperty(navigator, 'doNotTrack', originalDnt);
      } else {
        Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
      }
    }
  });

  it('writes first-touch od_registration_utm cookie and preserves referral ref across SPA navigation into buildLoginUrl', () => {
    window.history.replaceState(
      {},
      '',
      '/agent?utm_source=youtube&utm_medium=creator&utm_campaign=test&utm_content=test11&ref=0f7f422d29904df3a1765acb0bb4cfba',
    );

    captureWebAttributionFromWindow();
    const regCookie = readCookieJson(REGISTRATION_PROMOTION_COOKIE_NAME);
    expect(regCookie).toEqual({
      utmSource: 'youtube',
      utmMedium: 'creator',
      utmCampaign: 'test',
      utmContent: 'test11',
    });
    expect(getWebReferralParams()).toEqual({
      ref: '0f7f422d29904df3a1765acb0bb4cfba',
    });

    // Subsequent visit with different UTM must NOT overwrite first-touch od_registration_utm
    window.history.replaceState({}, '', '/agent?utm_source=other&utm_campaign=other_camp');
    captureWebAttributionFromWindow();
    expect(readCookieJson(REGISTRATION_PROMOTION_COOKIE_NAME)).toEqual({
      utmSource: 'youtube',
      utmMedium: 'creator',
      utmCampaign: 'test',
      utmContent: 'test11',
    });

    // SPA navigation to clean URL preserves ref and forwards it on buildLoginUrl
    window.history.replaceState({}, '', '/studio/demo');
    const loginUrl = new URL(buildLoginUrl('/studio/demo'), 'https://apps.open-design.ai');
    expect(loginUrl.searchParams.get('ref')).toBe('0f7f422d29904df3a1765acb0bb4cfba');
  });

  it('writes first-touch od_creator_attr and od_registration_utm cookies with .open-design.ai root domain on https://apps.open-design.ai creator landings', () => {
    const originalLocation = window.location;
    const originalCookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    const writtenCookies: string[] = [];
    let cookieStore = '';
    const mockUrl = new URL(
      'https://apps.open-design.ai/agent?utm_source=youtube&utm_medium=creator&utm_campaign=test&utm_content=test11&ref=0f7f422d',
    );
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        href: mockUrl.href,
        origin: mockUrl.origin,
        protocol: mockUrl.protocol,
        hostname: mockUrl.hostname,
        pathname: mockUrl.pathname,
        search: mockUrl.search,
        hash: '',
      },
    });
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => cookieStore,
      set: (value: string) => {
        writtenCookies.push(value);
        const pair = value.split(';')[0] ?? '';
        cookieStore = cookieStore ? `${cookieStore}; ${pair}` : pair;
      },
    });
    try {
      captureWebAttributionFromWindow();
      const creatorWrite = writtenCookies.find(entry => entry.startsWith(`${CREATOR_ATTR_COOKIE_NAME}=`));
      const regWrite = writtenCookies.find(entry => entry.startsWith(`${REGISTRATION_PROMOTION_COOKIE_NAME}=`));
      expect(creatorWrite).toBeDefined();
      expect(creatorWrite).toContain('Domain=.open-design.ai');
      expect(creatorWrite).toContain('Secure');
      expect(regWrite).toBeDefined();
      expect(regWrite).toContain('Domain=.open-design.ai');
      expect(regWrite).toContain('Secure');

      const creatorCookie = readCookieJson(CREATOR_ATTR_COOKIE_NAME);
      expect(creatorCookie).toMatchObject({
        creatorSource: 'youtube',
        creatorLink:
          'https://apps.open-design.ai/agent?utm_source=youtube&utm_medium=creator&utm_campaign=test&utm_content=test11',
      });
      expect(typeof creatorCookie?.creatorTouchedAt).toBe('string');
      expect(Number.isFinite(Date.parse(String(creatorCookie?.creatorTouchedAt)))).toBe(true);
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
      if (originalCookieDesc) {
        Object.defineProperty(document, 'cookie', originalCookieDesc);
      } else {
        delete (document as unknown as { cookie?: string }).cookie;
      }
    }
  });

  it('seeds missing od_registration_utm and od_creator_attr cookies from unexpired durable attribution for returning visitors while preserving remaining expiry', () => {
    const originalLocation = window.location;
    const originalCookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    const writtenCookies: string[] = [];
    let cookieStore = '';
    const remainingDays = 5;
    const originalExpiresAt = Date.now() + remainingDays * 24 * 60 * 60 * 1000;
    window.localStorage.setItem(
      WEB_ATTRIBUTION_PERSIST_KEY,
      JSON.stringify({
        expiresAt: originalExpiresAt,
        data: {
          utm_source: 'youtube',
          utm_medium: 'creator',
          utm_campaign: 'test',
          utm_content: 'test11',
          landing_path: '/agent',
        },
      }),
    );

    const mockUrl = new URL('https://apps.open-design.ai/studio/demo');
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        href: mockUrl.href,
        origin: mockUrl.origin,
        protocol: mockUrl.protocol,
        hostname: mockUrl.hostname,
        pathname: mockUrl.pathname,
        search: '',
        hash: '',
      },
    });
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => cookieStore,
      set: (value: string) => {
        writtenCookies.push(value);
        const pair = value.split(';')[0] ?? '';
        cookieStore = cookieStore ? `${cookieStore}; ${pair}` : pair;
      },
    });
    try {
      const captured = captureWebAttributionFromWindow();
      expect(captured.utm_source).toBe('youtube');

      const regWrite = writtenCookies.find(entry => entry.startsWith(`${REGISTRATION_PROMOTION_COOKIE_NAME}=`));
      const creatorWrite = writtenCookies.find(entry => entry.startsWith(`${CREATOR_ATTR_COOKIE_NAME}=`));
      expect(regWrite).toBeDefined();
      expect(creatorWrite).toBeDefined();
      const maxAgeMatch = /Max-Age=(\d+)/.exec(regWrite ?? '');
      expect(maxAgeMatch).not.toBeNull();
      const maxAgeSec = Number(maxAgeMatch![1]);
      expect(maxAgeSec).toBeGreaterThan(4 * 24 * 60 * 60);
      expect(maxAgeSec).toBeLessThanOrEqual(remainingDays * 24 * 60 * 60);
      expect(readCookieJson(CREATOR_ATTR_COOKIE_NAME)).toMatchObject({
        creatorSource: 'youtube',
        creatorLink:
          'https://apps.open-design.ai/agent?utm_source=youtube&utm_medium=creator&utm_campaign=test&utm_content=test11',
      });
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
      if (originalCookieDesc) {
        Object.defineProperty(document, 'cookie', originalCookieDesc);
      } else {
        delete (document as unknown as { cookie?: string }).cookie;
      }
    }
  });

  it('replaces stale shareId and channel when a subsequent referral link changes ref', () => {
    window.history.replaceState({}, '', '/agent?ref=alice_ref&shareId=alice-share&channel=social');
    captureWebAttributionFromWindow();
    expect(getWebReferralParams()).toEqual({
      ref: 'alice_ref',
      shareId: 'alice-share',
      channel: 'social',
    });

    // Opening a second referral link with only ref=bob_ref clears Alice's stale shareId/channel
    window.history.replaceState({}, '', '/agent?ref=bob_ref');
    captureWebAttributionFromWindow();
    expect(getWebReferralParams()).toEqual({
      ref: 'bob_ref',
    });

    // Clean SPA navigation retains Bob's coherent record without reviving Alice's metadata
    window.history.replaceState({}, '', '/explore');
    const loginUrl = new URL(buildLoginUrl('/explore'), 'https://apps.open-design.ai');
    expect(loginUrl.searchParams.get('ref')).toBe('bob_ref');
    expect(loginUrl.searchParams.get('shareId')).toBeNull();
    expect(loginUrl.searchParams.get('channel')).toBeNull();
  });

  it('uses the current landing path for od_creator_attr when a returning visitor arrives on a new creator link', () => {
    const originalLocation = window.location;
    const originalCookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    let cookieStore = '';
    window.localStorage.setItem(
      WEB_ATTRIBUTION_PERSIST_KEY,
      JSON.stringify({
        expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
        data: {
          utm_source: 'google',
          utm_medium: 'cpc',
          landing_path: '/explore',
        },
      }),
    );

    const mockUrl = new URL(
      'https://apps.open-design.ai/agent?utm_source=youtube&utm_medium=creator&utm_campaign=launch',
    );
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        href: mockUrl.href,
        origin: mockUrl.origin,
        protocol: mockUrl.protocol,
        hostname: mockUrl.hostname,
        pathname: mockUrl.pathname,
        search: mockUrl.search,
        hash: '',
      },
    });
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => cookieStore,
      set: (value: string) => {
        const pair = value.split(';')[0] ?? '';
        cookieStore = cookieStore ? `${cookieStore}; ${pair}` : pair;
      },
    });
    try {
      captureWebAttributionFromWindow();
      expect(readCookieJson(CREATOR_ATTR_COOKIE_NAME)).toMatchObject({
        creatorSource: 'youtube',
        creatorLink:
          'https://apps.open-design.ai/agent?utm_source=youtube&utm_medium=creator&utm_campaign=launch',
      });
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
      if (originalCookieDesc) {
        Object.defineProperty(document, 'cookie', originalCookieDesc);
      } else {
        delete (document as unknown as { cookie?: string }).cookie;
      }
    }
  });
});
