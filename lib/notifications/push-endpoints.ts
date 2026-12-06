// Safe in both browser and server. No credentials, crypto, or network code.
function canonicalEndpoint(endpoint: unknown): endpoint is string {
  // Exclude controls and whitespace before matching the exact provider path.
  // In JavaScript, $ can also match immediately before a final newline.
  return typeof endpoint === "string" && endpoint.length <= 2048
    && !/[^\x21-\x7e]/.test(endpoint);
}

export function isApplePushEndpoint(endpoint: unknown): endpoint is string {
  return canonicalEndpoint(endpoint)
    && /^https:\/\/web\.push\.apple\.com\/[A-Za-z0-9_-]+$/.test(endpoint);
}

/** Only the documented Chrome FCM Web Push path; no other Google URLs. */
export function isFcmPushEndpoint(endpoint: unknown): endpoint is string {
  return canonicalEndpoint(endpoint)
    && /^https:\/\/fcm\.googleapis\.com\/fcm\/send\/[A-Za-z0-9_:-]+$/.test(endpoint);
}

export function isAllowedPushEndpoint(endpoint: unknown, allowFcm = false): endpoint is string {
  return isApplePushEndpoint(endpoint) || (allowFcm && isFcmPushEndpoint(endpoint));
}
