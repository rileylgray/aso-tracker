// A stand-in for Google's servers, so the tests stay offline. Install it with
// `globalThis.fetch = fakeGoogle(options)`; `options` can be changed between calls.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const compact = (d) => d.replaceAll('-', '');
const days = (from, to) => {
  const out = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400e3) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
const iso = ({ year, month, day }) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

export const IDS = { fbIos: 'properties/10/dataStreams/1', fbAndroid: 'properties/10/dataStreams/2', adIos: 'ca-app-pub-123~1', adAndroid: 'ca-app-pub-123~2', fbOther: 'properties/10/dataStreams/4', adOther: 'ca-app-pub-123~4' };

export const fakeGoogle = (opts = {}) => {
  const calls = opts.calls ??= [];
  const places = opts.countries ?? ['US', 'DE'];
  const n = opts.numbers ?? (() => 10); // (metric, country, date, app) => number
  return async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
    calls.push({ url: `${u.host}${u.pathname}`, body, auth: init.headers?.Authorization });
    opts.during?.(`${u.host}${u.pathname}`); // something that happens while Google is still answering

    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') {
      if (body.grant_type === 'refresh_token') return opts.revoked ? json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400) : json({ access_token: 'access-2', expires_in: 3600 });
      return json({
        access_token: 'access-1', refresh_token: 'refresh-secret', expires_in: 3600,
        scope: opts.granted ?? 'openid https://www.googleapis.com/auth/analytics.readonly https://www.googleapis.com/auth/admob.readonly',
        id_token: `x.${Buffer.from(JSON.stringify({ email: 'dev@example.com' })).toString('base64url')}.x`,
      });
    }
    if (u.host === 'oauth2.googleapis.com') return json({});
    if (u.host === 'itunes.apple.com') return json({ results: [{ bundleId: 'com.Test.App' }] });
    if (opts.off?.includes(u.host)) return json({ error: { code: 403, message: 'API has not been used', details: [{ reason: 'SERVICE_DISABLED' }] } }, 403);

    if (u.pathname === '/v1beta/accountSummaries') return json(opts.noFirebase ? {} : { accountSummaries: [{ propertySummaries: [{ property: 'properties/10', displayName: 'Test property' }] }] });
    if (u.pathname === '/v1beta/properties/10/dataStreams') {
      return json({ dataStreams: [
        { name: IDS.fbIos, displayName: 'Test (iOS)', iosAppStreamData: { bundleId: 'com.test.app' } },
        { name: IDS.fbAndroid, displayName: 'Test (Android)', androidAppStreamData: { packageName: 'com.test.app' } },
        { name: 'properties/10/dataStreams/3', displayName: 'Website', webStreamData: {} },
        { name: IDS.fbOther, displayName: 'Other (iOS)', iosAppStreamData: { bundleId: 'com.other.app' } },
      ] });
    }
    if (u.pathname === '/v1beta/properties/10:runReport') {
      const [{ startDate, endDate }] = body.dateRanges;
      const app = `properties/10/dataStreams/${body.dimensionFilter.filter.inListFilter.values[0]}`;
      const rows = days(startDate, endDate).flatMap((d) => [...places, '(not set)'].map((c) => ({
        dimensionValues: [{ value: compact(d) }, { value: c }],
        metricValues: [n('new', c, d, app), n('active', c, d, app) * 10, n('sessions', c, d, app) * 20, n('secs', c, d, app) * 600].map((v) => ({ value: String(v) })),
      })));
      return json({ rowCount: rows.length, rows: rows.slice(body.offset, body.offset + (opts.pageRows ?? body.limit)) });
    }
    if (u.pathname === '/v1/accounts') return json(opts.noAdmob ? {} : { account: [{ name: 'accounts/pub-123', currencyCode: opts.currency ?? 'EUR' }] });
    if (u.pathname === '/v1/accounts/pub-123/apps') {
      return json({ apps: [
        { appId: IDS.adIos, platform: 'IOS', linkedAppInfo: { appStoreId: '111111111', displayName: 'Test iOS' } },
        { appId: IDS.adAndroid, platform: 'ANDROID', manualAppInfo: { displayName: 'Test Android, not linked' } },
        { appId: IDS.adOther, platform: 'IOS', manualAppInfo: { displayName: 'Other iOS' } },
      ] });
    }
    if (/^\/v1\/accounts\/pub-123\/(mediation|network)Report:generate$/.test(u.pathname)) {
      const { dateRange: r, dimensionFilters: [{ matchesAny }] } = body.reportSpec;
      if (opts.noMediation && u.pathname.includes('mediation')) return json([{ header: {} }, { footer: {} }]);
      return json([{ header: {} }, ...days(iso(r.startDate), iso(r.endDate)).flatMap((d) => matchesAny.values.flatMap((app) => places.map((c) => ({ row: {
        dimensionValues: { DATE: { value: compact(d) }, APP: { value: app }, COUNTRY: { value: c } },
        metricValues: { ESTIMATED_EARNINGS: { microsValue: String(Math.round(n('revenue', c, d, app) * 1e6)) }, IMPRESSIONS: { integerValue: String(n('impressions', c, d, app) * 100) }, AD_REQUESTS: { integerValue: '200' }, MATCHED_REQUESTS: { integerValue: '180' } },
      } })))), { footer: {} }]);
    }
    return json({ error: { message: `fake Google has no ${u.host}${u.pathname}` } }, 404);
  };
};
