/**
 * Ease-of-use step 5: the assistant's mic needs the microphone and the
 * phone's speech recognizer, with permission text that says what happens.
 */
import appJson from "../../../app.json";

const expo = (appJson as any).expo;
const plugin = (name: string) => expo.plugins.find((p: unknown) => (Array.isArray(p) ? p[0] : p) === name);

it("SP.1 includes the speech recognition plugin with honest permission text", () => {
  const entry = plugin("expo-speech-recognition");
  expect(Array.isArray(entry)).toBe(true);
  const opts = entry[1];
  expect(opts.microphonePermission).toMatch(/assistant/);
  expect(opts.speechRecognitionPermission).toMatch(/assistant/);
  // We receive text only; the recognizer is the phone's own (Apple or Google).
  expect(opts.speechRecognitionPermission).toMatch(/text/);
  expect(opts.androidSpeechServicePackages).toContain("com.google.android.googlequicksearchbox");
});

it("SP.2 no longer blocks the microphone on Android", () => {
  expect(expo.android.blockedPermissions ?? []).not.toContain("android.permission.RECORD_AUDIO");
});

it("SP.3 still keeps the photo picker from asking for the microphone", () => {
  expect(plugin("expo-image-picker")[1].microphonePermission).toBe(false);
});
