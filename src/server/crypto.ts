import crypto from 'node:crypto';

export function md5Upper(input: string): string {
  return crypto.createHash('md5').update(input).digest('hex').toUpperCase();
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

export function computeStalkerDeviceInfo(
  rawMac: string,
  model = 'MAG250',
  extras: DeviceExtras = {}
): ComputedDeviceInfo {
  const mac = rawMac.trim().toUpperCase();
  const sn = md5Upper(mac);
  const snCut = extras.sn_cut?.trim()
    ? extras.sn_cut.trim()
    : extras.sn?.trim()
      ? extras.sn.trim().slice(0, 13)
      : sn.slice(0, 13);
  const deviceId = extras.device_id?.trim() ? extras.device_id.trim() : sha256Upper(mac);
  const deviceId2 = extras.device_id2?.trim() ? extras.device_id2.trim() : deviceId;
  const signature = extras.signature?.trim()
    ? extras.signature.trim()
    : sha256Upper(snCut + mac);

  return {
    mac,
    sn,
    snCut,
    deviceId,
    deviceId2,
    signature,
    model: model || 'MAG250',
  };
}
