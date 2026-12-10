// Presenter login: one shared password, then a signed, HttpOnly cookie.

import crypto from 'node:crypto';

export const COOKIE = 'hydra_admin';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

export function makeAuth({ password, secret }) {
  if (!password) throw new Error('makeAuth needs a password');
  if (!secret) throw new Error('makeAuth needs a secret');
  const expected = sha(password);
  const cookieValue = crypto.createHmac('sha256', secret).update('hydra-admin-v1').digest('base64url');
  const cookieHash = sha(cookieValue);

  return {
    cookieValue,
    checkPassword(given) {
      return crypto.timingSafeEqual(sha(given ?? ''), expected);
    },
    isAdmin(cookieHeader) {
      const value = readCookie(cookieHeader, COOKIE);
      return value ? crypto.timingSafeEqual(sha(value), cookieHash) : false;
    },
  };
}

export function readCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
