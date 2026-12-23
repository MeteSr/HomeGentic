/** Browser subscriptions and device tokens with the shape the push services really issue. */
const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** An uncompressed P-256 point: 0x04, then 64 bytes. */
export const p256dh = (n = 1) => b64url(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, n)]));
/** The 16-byte auth secret. */
export const authKey = (n = 1) => b64url(Buffer.alloc(16, n));

export const browserSub = (n = 1, endpoint = `https://fcm.googleapis.com/fcm/send/sub-${n}`) => ({
  endpoint,
  keys: { p256dh: p256dh(n), auth: authKey(n) },
});

export const IOS_TOKEN = "ab12".repeat(16);
export const ANDROID_TOKEN = "cXyZ_fcm-token:APA91b" + "Hq3".repeat(40);
