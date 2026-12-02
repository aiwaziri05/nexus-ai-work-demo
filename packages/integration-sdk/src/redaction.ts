const SENSITIVE_KEY_PATTERN =
  /(secret|token|password|passwd|authorization|api[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|private[-_]?key|cvv|card[-_]?number)/i;

const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;

export function redactString(input: string, extraSecrets: string[] = []): string {
  let out = input.replace(BEARER_PATTERN, 'Bearer [REDACTED]');
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export function redactUnknown(value: unknown, extraSecrets: string[] = [], depth = 0): unknown {
  if (depth > 8) {
    return '[TRUNCATED]';
  }
  if (typeof value === 'string') {
    return redactString(value, extraSecrets);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, extraSecrets, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = redactUnknown(val, extraSecrets, depth + 1);
    }
  }
  return result;
}
