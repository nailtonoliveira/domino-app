import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { ROOM_CODE_ALPHABET, type RoomCode } from '@domino/protocol';

const ROOM_CODE_LENGTH = 6;
const TOKEN_BYTES = 16; // 128-bit CSPRNG token
const SALT_BYTES = 16;
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/** Generates a 6-character CSPRNG room code from the unambiguous protocol alphabet. */
export function generateRoomCode(): RoomCode {
  const alphabetLen = ROOM_CODE_ALPHABET.length;
  // Use rejection sampling so any alphabet length remains free of modulo bias.
  const maxValidByte = Math.floor(256 / alphabetLen) * alphabetLen;
  let code = '';

  while (code.length < ROOM_CODE_LENGTH) {
    const bytes = randomBytes(ROOM_CODE_LENGTH - code.length);
    for (const byte of bytes) {
      if (byte < maxValidByte) {
        const idx = byte % alphabetLen;
        code += ROOM_CODE_ALPHABET[idx];
        if (code.length === ROOM_CODE_LENGTH) {
          break;
        }
      }
    }
  }

  return code as RoomCode;
}

/** Generates a 128-bit CSPRNG player token encoded as base64url. */
export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** Computes the SHA-256 hex digest of a player token for storage. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Hashes a room password with `scrypt` and a random 16-byte salt. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derivedKey = await scryptAsync(password, salt);
  return `scrypt$${salt.toString('hex')}$${derivedKey.toString('hex')}`;
}

/** Verifies a plaintext password against a stored `scrypt` hash in constant time. */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }

  const saltHex = parts[1];
  const hashHex = parts[2];
  if (!saltHex || !hashHex || !/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expectedKey = Buffer.from(hashHex, 'hex');
  if (salt.length !== SALT_BYTES || expectedKey.length !== SCRYPT_KEYLEN) {
    return false;
  }

  const derivedKey = await scryptAsync(password, salt);
  if (derivedKey.length !== expectedKey.length) {
    return false;
  }

  return timingSafeEqual(derivedKey, expectedKey);
}
