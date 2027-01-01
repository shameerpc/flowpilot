import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import axios from 'axios';
import { ApiError } from './ApiError.js';

export const FLOWPILOT_USER_AGENT = 'FlowPilotBot/1.0 (+https://flowpilot.app)';
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

const MAX_URL_LENGTH = 2048;
const DNS_LOOKUP_TIMEOUT_MS = 5000;
const IPV4_MAX = 0xffff_ffffn;
const IPV6_MAX = (1n << 128n) - 1n;

const parseIpv4ToBigInt = (ip) => {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
};

const parseIpv6ToBigInt = (rawIp) => {
  let ip = rawIp.toLowerCase();
  const zoneIndex = ip.indexOf('%');
  if (zoneIndex !== -1) ip = ip.slice(0, zoneIndex);

  // Convert embedded dotted-quad IPv4 tail into two 16-bit hex groups.
  if (ip.includes('.')) {
    const lastColon = ip.lastIndexOf(':');
    const ipv4Val = parseIpv4ToBigInt(ip.slice(lastColon + 1));
    if (ipv4Val === null) return null;
    const high = Number((ipv4Val >> 16n) & 0xffffn).toString(16);
    const low = Number(ipv4Val & 0xffffn).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColon = ip.indexOf('::');
  let groups;
  if (doubleColon !== -1) {
    const left = ip.slice(0, doubleColon).split(':').filter(Boolean);
    const right = ip.slice(doubleColon + 2).split(':').filter(Boolean);
    const missing = 8 - left.length - right.length;
    if (missing < 0) return null;
    groups = [...left, ...new Array(missing).fill('0'), ...right];
  } else {
    groups = ip.split(':');
  }

  if (groups.length !== 8) return null;

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
};

const buildCidrs = (entries, familyBits) => {
  const maxVal = familyBits === 32 ? IPV4_MAX : IPV6_MAX;
  const parse = familyBits === 32 ? parseIpv4ToBigInt : parseIpv6ToBigInt;
  return entries.map(([base, prefix]) => {
    const baseVal = parse(base);
    const hostBits = BigInt(familyBits - prefix);
    const mask = hostBits === 0n ? maxVal : (maxVal >> hostBits) << hostBits;
    return { base: baseVal, mask };
  });
};

const matchesAnyCidr = (value, cidrs) =>
  cidrs.some(({ base, mask }) => (value & mask) === base);

// Non-public IPv4 ranges: loopback, RFC1918 private, link-local (metadata), CGNAT,
// unspecified, multicast, reserved, benchmarking, documentation, and 6to4 relay space.
const IPV4_BLOCKLIST = buildCidrs(
  [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ],
  32
);

const IPV6_BLOCKLIST = buildCidrs(
  [
    ['::', 128], // unspecified
    ['::1', 128], // loopback
    ['::', 96], // IPv4-compatible (legacy)
    ['64:ff9b:1::', 48], // local-use NAT64
    ['100::', 64], // discard-only
    ['2001::', 32], // Teredo (obfuscated embedded IPv4)
    ['2001:20::', 28], // ORCHIDv2 non-routable identifiers
    ['2001:db8::', 32], // documentation
    ['fc00::', 7], // unique local (includes AWS fd00:ec2::254 metadata)
    ['fe80::', 10], // link-local
    ['ff00::', 8], // multicast
    ['3fff::', 20], // documentation (RFC 9637)
  ],
  128
);

const IPV4_MAPPED_CIDR = buildCidrs([['::ffff:0:0', 96]], 128)[0];
const NAT64_WELL_KNOWN_CIDR = buildCidrs([['64:ff9b::', 96]], 128)[0];
const SIXTO4_CIDR = buildCidrs([['2002::', 16]], 128)[0];

const isPublicIpv4Value = (value) => !matchesAnyCidr(value, IPV4_BLOCKLIST);

const isPublicIpv6Value = (value) => {
  // Unwrap IPv4 embedded inside special IPv6 transition prefixes so addresses
  // like ::ffff:127.0.0.1, 64:ff9b::7f00:1 or 2002:7f00:1:: cannot bypass checks.
  if (matchesAnyCidr(value, [IPV4_MAPPED_CIDR])) {
    return isPublicIpv4Value(value & IPV4_MAX);
  }
  if (matchesAnyCidr(value, [NAT64_WELL_KNOWN_CIDR])) {
    return isPublicIpv4Value(value & IPV4_MAX);
  }
  if (matchesAnyCidr(value, [SIXTO4_CIDR])) {
    return isPublicIpv4Value((value >> 80n) & IPV4_MAX);
  }

  return !matchesAnyCidr(value, IPV6_BLOCKLIST);
};

export const isPublicIpAddress = (rawIp) => {
  if (typeof rawIp !== 'string') return false;
  let clean = rawIp.trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }

  const family = net.isIP(clean);
  if (family === 4) {
    const value = parseIpv4ToBigInt(clean);
    return value !== null && isPublicIpv4Value(value);
  }
  if (family === 6) {
    const value = parseIpv6ToBigInt(clean);
    return value !== null && isPublicIpv6Value(value);
  }
  return false;
};

const BLOCKED_EXACT_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google',
  'instance-data',
  'broadcasthost',
  'ip6-localhost',
  'ip6-loopback',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.localdomain',
  '.local',
  '.internal',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '.private',
  '.svc',
  '.cluster',
  '.docker',
  '.test',
  '.invalid',
];

const LABEL_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// Throws safe errors on private IPs and internal/unqualified hostnames without
// echoing internal addresses or network details back to the caller.
const assertHostnameAllowed = (hostname) => {
  if (!hostname || hostname.length > 253) {
    throw new ApiError(400, 'Invalid website hostname', 'INVALID_URL');
  }

  if (net.isIP(hostname) !== 0) {
    if (!isPublicIpAddress(hostname)) {
      throw new ApiError(
        400,
        'Website URL must point to a public IP address',
        'URL_NOT_ALLOWED'
      );
    }
    return { isIp: true, hostname };
  }

  if (
    BLOCKED_EXACT_HOSTNAMES.has(hostname) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix)) ||
    !hostname.includes('.')
  ) {
    throw new ApiError(
      400,
      'Website URL cannot point to localhost, internal or private hostnames',
      'URL_NOT_ALLOWED'
    );
  }

  const labels = hostname.split('.');
  if (!labels.every((label) => LABEL_PATTERN.test(label))) {
    throw new ApiError(400, 'Invalid website hostname', 'INVALID_URL');
  }

  // Numeric top-level label that was not parsed as an IP is suspicious.
  if (/^\d+$/.test(labels[labels.length - 1])) {
    throw new ApiError(400, 'Invalid website hostname', 'INVALID_URL');
  }

  return { isIp: false, hostname };
};

const defaultLookup = (hostname, options) => dns.lookup(hostname, options);

const withTimeout = async (promise, timeoutMs, onTimeoutError) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(onTimeoutError()), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const assertDnsResolvesToPublicIps = async (hostname, lookupFn) => {
  let records;
  try {
    records = await withTimeout(
      lookupFn(hostname, { all: true, verbatim: true }),
      DNS_LOOKUP_TIMEOUT_MS,
      () => new Error('DNS lookup timed out')
    );
  } catch {
    // Fail closed on DNS errors/timeouts; never reveal underlying DNS error details.
    throw new ApiError(
      400,
      'Website domain could not be resolved',
      'URL_DNS_UNRESOLVABLE'
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new ApiError(
      400,
      'Website domain could not be resolved',
      'URL_DNS_UNRESOLVABLE'
    );
  }

  // Check EVERY resolved record: mixed public+private answers (round-robin DNS
  // rebinding) must not be allowed. Never include resolved internal IPs in errors.
  const validatedRecords = [];
  for (const record of records) {
    const address = typeof record === 'string' ? record : record?.address;
    if (!isPublicIpAddress(address)) {
      throw new ApiError(
        400,
        'Website domain resolves to a non-public address',
        'URL_NOT_ALLOWED'
      );
    }
    validatedRecords.push({
      address,
      family: net.isIP(address) || (typeof record === 'object' ? record?.family : 4) || 4,
    });
  }

  return validatedRecords;
};

// Validates and canonicalizes a website URL and performs SSRF checks (syntax,
// protocol, credentials, IP literal, internal hostname, and DNS resolution).
// Never makes HTTP requests to the target URL. Optional `lookup` is for server-side
// dependency injection only (never pass client-controlled data to it).
export const normalizeAndValidateWebsiteUrl = async (rawUrl, options = {}) => {
  if (typeof rawUrl !== 'string') {
    throw new ApiError(400, 'Website URL must be a string', 'INVALID_URL');
  }

  let input = rawUrl.trim();
  if (!input || input.length > MAX_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(input)) {
    throw new ApiError(400, 'Invalid website URL', 'INVALID_URL');
  }

  // Scheme handling: support host[:port] shorthand by defaulting to https://.
  if (!/^https?:\/\//i.test(input)) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input)) {
      throw new ApiError(
        400,
        'Only http and https URLs are supported',
        'INVALID_URL'
      );
    }
    const schemeLike = input.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/);
    // Treat "host:port" (digits after colon) as host shorthand; otherwise a non-HTTP scheme.
    if (
      schemeLike &&
      !schemeLike[1].includes('.') &&
      !/^\d+(\/|$)/.test(schemeLike[2])
    ) {
      throw new ApiError(
        400,
        'Only http and https URLs are supported',
        'INVALID_URL'
      );
    }
    input = `https://${input}`;
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new ApiError(400, 'Invalid website URL', 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ApiError(400, 'Only http and https URLs are supported', 'INVALID_URL');
  }

  if (parsed.username || parsed.password) {
    throw new ApiError(
      400,
      'Website URLs must not contain embedded credentials',
      'INVALID_URL'
    );
  }

  let cleanHostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  cleanHostname = cleanHostname.replace(/\.+$/, '');

  const { isIp } = assertHostnameAllowed(cleanHostname);

  let addresses = [];
  if (!isIp) {
    addresses = await assertDnsResolvesToPublicIps(
      cleanHostname,
      options.lookup ?? defaultLookup
    );
  } else {
    addresses = [{ address: cleanHostname, family: net.isIP(cleanHostname) }];
  }

  parsed.hash = '';
  const hostForUrl = isIp && net.isIP(cleanHostname) === 6 ? `[${cleanHostname}]` : cleanHostname;
  const portPart = parsed.port ? `:${parsed.port}` : '';
  const pathAndQuery = `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}`;
  const normalizedUrl = `${parsed.protocol}//${hostForUrl}${portPart}${pathAndQuery}`;

  return {
    url: normalizedUrl,
    normalizedUrl,
    hostname: cleanHostname,
    addresses,
  };
};

// Pins the socket connection to a pre-validated public IP to prevent DNS-rebinding TOCTOU.
// Supports both legacy (address, family) and Node 20/22 autoSelectFamily ({ all: true }) lookups.
export const createPinnedAgents = (pinned) => {
  const pinnedLookup = (_hostname, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    const options = typeof opts === 'object' && opts !== null ? opts : {};
    const family = pinned.family || 4;
    if (options.all) {
      return callback(null, [{ address: pinned.address, family }]);
    }
    return callback(null, pinned.address, family);
  };
  return {
    httpAgent: new http.Agent({ lookup: pinnedLookup, keepAlive: false }),
    httpsAgent: new https.Agent({ lookup: pinnedLookup, keepAlive: false }),
  };
};

// Performs an SSRF-safe HTTP request with manual redirect validation, IP pinning,
// timeout, clear User-Agent, and strict body-size cap.
export const ssrfSafeFetch = async (
  rawUrl,
  {
    method = 'GET',
    timeoutMs = 10_000,
    maxRedirects = 5,
    maxBytes = 2 * 1024 * 1024,
    userAgent = FLOWPILOT_USER_AGENT,
    accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
    lookup,
    httpClient = axios,
  } = {}
) => {
  let currentUrl = rawUrl;
  let currentMethod = method.toUpperCase();
  const startedAt = Date.now();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await normalizeAndValidateWebsiteUrl(currentUrl, { lookup });
    const pinned = validated.addresses?.[0];
    const agents = pinned ? createPinnedAgents(pinned) : {};

    const response = await httpClient.request({
      url: validated.normalizedUrl,
      method: currentMethod,
      timeout: timeoutMs,
      maxRedirects: 0,
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
      responseType: 'text',
      transformResponse: [(data) => data],
      validateStatus: () => true,
      headers: {
        'User-Agent': userAgent,
        Accept: accept,
      },
      ...agents,
    });

    const statusCode = response?.status;
    const location = response?.headers?.location || response?.headers?.Location;

    if (REDIRECT_STATUS_CODES.has(statusCode) && location) {
      if (hop === maxRedirects) {
        throw new ApiError(400, 'Website exceeded maximum redirect limit', 'URL_UNREACHABLE');
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, validated.normalizedUrl).toString();
      } catch {
        throw new ApiError(400, 'Website returned an invalid redirect URL', 'URL_UNREACHABLE');
      }
      currentUrl = nextUrl;
      if (statusCode === 303 || ((statusCode === 301 || statusCode === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
      }
      continue;
    }

    const bodyText = typeof response?.data === 'string' ? response.data : '';
    const responseTimeMs = Math.max(0, Date.now() - startedAt);
    const contentLengthHeader = Number(response?.headers?.['content-length']);
    const pageSizeBytes =
      Number.isFinite(contentLengthHeader) && contentLengthHeader >= 0
        ? contentLengthHeader
        : Buffer.byteLength(bodyText, 'utf8');

    return {
      url: validated.normalizedUrl,
      statusCode,
      headers: response?.headers || {},
      data: bodyText,
      responseTimeMs,
      pageSizeBytes,
      redirects: hop,
    };
  }

  throw new ApiError(400, 'Website exceeded maximum redirect limit', 'URL_UNREACHABLE');
};

// Live HEAD/GET reachability probe run before saving a website.
// Fails with 400 URL_UNREACHABLE if the domain is unreachable, times out, returns 404, or 5xx.
export const checkUrlReachability = async (
  rawUrl,
  {
    timeoutMs = 8_000,
    maxRedirects = 5,
    userAgent = FLOWPILOT_USER_AGENT,
    lookup,
    httpClient = axios,
  } = {}
) => {
  try {
    let result = await ssrfSafeFetch(rawUrl, {
      method: 'HEAD',
      timeoutMs,
      maxRedirects,
      maxBytes: 64 * 1024,
      userAgent,
      lookup,
      httpClient,
    });

    // Some servers reject HEAD (400/403/405/501); retry with GET once.
    if ([400, 403, 405, 501].includes(result.statusCode)) {
      result = await ssrfSafeFetch(rawUrl, {
        method: 'GET',
        timeoutMs,
        maxRedirects,
        maxBytes: 256 * 1024,
        userAgent,
        lookup,
        httpClient,
      });
    }

    if (result.statusCode === 404 || result.statusCode === 410) {
      throw new ApiError(
        400,
        `Website URL returned HTTP ${result.statusCode} (page not found)`,
        'URL_UNREACHABLE'
      );
    }

    if (result.statusCode >= 500) {
      throw new ApiError(
        400,
        `Website server is currently unavailable (HTTP ${result.statusCode})`,
        'URL_UNREACHABLE'
      );
    }

    return {
      reachable: true,
      statusCode: result.statusCode,
      finalUrl: result.url,
      responseTimeMs: result.responseTimeMs,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') {
      throw new ApiError(
        400,
        'Website did not respond in time (connection timed out)',
        'URL_UNREACHABLE'
      );
    }
    throw new ApiError(
      400,
      'Website domain could not be reached. Please verify the URL is live and publicly accessible.',
      'URL_UNREACHABLE'
    );
  }
};
