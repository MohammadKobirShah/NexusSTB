import crypto from 'node:crypto';

export function md5Upper(input: string): string {
  return crypto.createHash('md5').update(input).digest('hex').toUpperCase();
}

export function sha1Lower(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').toLowerCase();
}

export function sha256Upper(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').toUpperCase();
}

export function generateXorKey(length = 64): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export function generateRandomToken(byteLength = 24): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function xorEncode(plainText: string, key: string): string {
  if (!key) throw new Error('Missing XOR key');
  const inputBuf = Buffer.from(plainText, 'utf8');
  const keyBuf = Buffer.from(key, 'utf8');
  const outBuf = Buffer.allocUnsafe(inputBuf.length);
  for (let i = 0; i < inputBuf.length; i++) {
    outBuf[i] = inputBuf[i] ^ keyBuf[i % keyBuf.length];
  }
  return outBuf.toString('base64url');
}

export function xorDecode(encoded: string, key: string): string {
  if (!key || !encoded) return '';
  try {
    // Support both base64url (-, _) and standard base64 (+, /)
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    const dataBuf = Buffer.from(padded, 'base64');
    const keyBuf = Buffer.from(key, 'utf8');
    const outBuf = Buffer.allocUnsafe(dataBuf.length);
    for (let i = 0; i < dataBuf.length; i++) {
      outBuf[i] = dataBuf[i] ^ keyBuf[i % keyBuf.length];
    }
    return outBuf.toString('utf8');
  } catch {
    return '';
  }
}

export interface ComputedDeviceInfo {
  mac: string;
  sn: string;
  snCut: string;
  deviceId: string;
  deviceId2: string;
  signature: string;
  model: string;
}

export interface DeviceExtras {
  sn?: string;
  sn_cut?: string;
  device_id?: string;
  device_id2?: string;
  signature?: string;
}

export function sanitizeStalkerPortalUrl(raw: string): string {
  let clean = String(raw || '').trim();
  if (!clean) return '';

  // Unwrap Markdown link syntax [label](url) -> url
  const mdMatch = clean.match(/^\[[^\]]*\]\((https?:\/\/[^)\s]+)\)$/i);
  if (mdMatch) {
    clean = mdMatch[1].trim();
  } else {
    const embeddedMd = clean.match(/\]\((https?:\/\/[^)\s]+)\)/i);
    if (embeddedMd) {
      clean = embeddedMd[1].trim();
    } else {
      const httpMatch = clean.match(/(https?:\/\/[^\s<>"')\]`]+)/i);
      if (httpMatch) {
        clean = httpMatch[1].trim();
      }
    }
  }

  // Strip common pasted prefixes like "Portal URL:" or "URL-"
  clean = clean
    .replace(/^(?:portal\s*url|server\s*url|portal|server|url)\s*[:=-]\s*/i, '')
    .replace(/^[<"'`\s]+|[>"'`\s]+$/g, '')
    .trim();

  if (clean && !/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }
  return clean;
}

export function sanitizeMacAddress(raw: string): string {
  let clean = String(raw || '').trim();
  if (!clean) return '';

  // Extract explicit colon/dash-separated MAC if embedded in pasted text (e.g. "MAC- 00:1A:79:00:09:D9")
  const sepMatch = clean.match(/([0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5})/);
  if (sepMatch) {
    return sepMatch[1].replace(/-/g, ':').toUpperCase();
  }

  clean = clean.replace(/^(?:mac\s*address|mac)\s*[:=-]\s*/i, '').trim();
  const hexOnly = clean.replace(/[^0-9A-Fa-f]/g, '');
  if (hexOnly.length === 12) {
    return (hexOnly.match(/.{2}/g) || []).join(':').toUpperCase();
  }
  return clean.toUpperCase();
}

export function sanitizeDeviceField(raw: string | undefined): string {
  if (!raw) return '';
  return String(raw)
    .trim()
    .replace(
      /^(?:serial\s*number|serial|sn_cut|sn|device\s*id\s*[12]?|device_id2?|dev\s*id\s*[12]?|signature|sig)\s*[:=-]\s*/i,
      ''
    )
    .replace(/^[:=\-\s"'`]+|[\s"'`]+$/g, '')
    .trim();
}

export function computeStalkerDeviceInfo(
  rawMac: string,
  model = 'MAG250',
  extras: DeviceExtras = {}
): ComputedDeviceInfo {
  const mac = sanitizeMacAddress(rawMac);
  const sn = md5Upper(mac);
  const cleanSnCut = sanitizeDeviceField(extras.sn_cut);
  const cleanSn = sanitizeDeviceField(extras.sn);
  const cleanDev1 = sanitizeDeviceField(extras.device_id);
  const cleanDev2 = sanitizeDeviceField(extras.device_id2);
  const cleanSig = sanitizeDeviceField(extras.signature);

  const snCut = cleanSnCut
    ? cleanSnCut.toUpperCase()
    : cleanSn
      ? cleanSn.slice(0, 13).toUpperCase()
      : sn.slice(0, 13);
  const deviceId = cleanDev1 ? cleanDev1.toUpperCase() : sha256Upper(mac);
  const deviceId2 = cleanDev2 ? cleanDev2.toUpperCase() : deviceId;
  const signature = cleanSig ? cleanSig.toUpperCase() : sha256Upper(snCut + mac);

  return {
    mac,
    sn,
    snCut,
    deviceId,
    deviceId2,
    signature,
    model: (model || 'MAG250').trim().toUpperCase(),
  };
}
