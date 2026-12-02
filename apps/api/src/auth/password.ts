import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// scrypt with these parameters takes about a tenth of a second and 32 MB per
// guess: slow enough to make guessing a stolen database expensive, fast
// enough for a login. Node's own scrypt, so no password library is needed.
const N = 1 << 15,
  R = 8,
  P = 1,
  KEY_BYTES = 64,
  SALT_BYTES = 32,
  MAXMEM = 256 * 1024 * 1024;

const derive = (password: string, salt: Buffer, n: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      KEY_BYTES,
      { N: n, r: R, p: P, maxmem: MAXMEM },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );

/** The password as it is stored: scrypt$N$r$p$salt$key, base64 for the two. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, N);
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

/** Whether the password matches the stored hash. A hash written with other
 *  parameters is checked with those parameters, so they can be raised later
 *  without resetting anyone's password. */
export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const [scheme, n, , , salt, key] = stored.split("$");
  const cost = Number(n);
  if (scheme !== "scrypt" || !Number.isInteger(cost) || cost < 2 || cost > 1 << 20)
    return false;
  const saltBytes = Buffer.from(salt ?? "", "base64"),
    keyBytes = Buffer.from(key ?? "", "base64");
  if (!saltBytes.length || keyBytes.length !== KEY_BYTES) return false;
  return timingSafeEqual(await derive(password, saltBytes, cost), keyBytes);
}
