import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { ErrorResponse } from "@/types/error";

const KEY = Buffer.from(process.env.ENCRYPTION_KEY || "", "hex"); // 32 bytes

export function encrypt(plaintext: string): string | ErrorResponse {
  if (KEY.length !== 32) {
    return {
      error: "EncryptionKeyMissing",
      message: "ENCRYPTION_KEY is missing or not 64 hex chars",
    };
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", KEY, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decrypt(payload: string): string | ErrorResponse {
  if (KEY.length !== 32) {
    return {
      error: "EncryptionKeyMissing",
      message: "ENCRYPTION_KEY is missing or not 64 hex chars",
    };
  }

  const buf = Buffer.from(payload, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
}
