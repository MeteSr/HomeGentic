/**
 * The assistant sheet's mic (ease-of-use step 5): the phone's own speech
 * recognizer (Apple's or Google's) turns speech into text; HomeGentic gets
 * only the text. Live words show while the user speaks, and the final words
 * are handed to `onFinal` once. A build without the native speech module (an
 * older app binary, Expo Go) just has no mic.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ExpoSpeechRecognitionModule as RecognizerModule } from "expo-speech-recognition";

type Recognizer = typeof RecognizerModule;

function loadRecognizer(): Recognizer | null {
  try {
    // Loaded lazily: importing the package throws when the native module isn't in this build.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (
      (require("expo-speech-recognition") as { ExpoSpeechRecognitionModule?: Recognizer })
        .ExpoSpeechRecognitionModule ?? null
    );
  } catch {
    return null;
  }
}

const SETTINGS_HINT =
  "Turn on the microphone and speech recognition for HomeGentic in Settings, or type your question.";

function errorText(code: string): string | null {
  switch (code) {
    case "aborted":
      return null;
    case "no-speech":
    case "speech-timeout":
      return "Didn't catch that. Tap the mic and try again.";
    case "not-allowed":
    case "service-not-allowed":
      return SETTINGS_HINT;
    default:
      return "Voice input isn't working right now. Type your question instead.";
  }
}

function recognizerAvailable(recognizer: Recognizer | null): boolean {
  try {
    return !!recognizer && recognizer.isRecognitionAvailable();
  } catch {
    return false;
  }
}

export function useSpeechInput(onFinal: (text: string) => void) {
  const [recognizer] = useState(loadRecognizer);
  const [available] = useState(() => recognizerAvailable(recognizer));
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  useEffect(() => {
    if (!recognizer) return;
    const subs = [
      recognizer.addListener("result", (e) => {
        const words = e.results[0]?.transcript ?? "";
        if (!e.isFinal) {
          setTranscript(words);
          return;
        }
        setTranscript("");
        if (words.trim()) onFinalRef.current(words.trim());
      }),
      recognizer.addListener("end", () => {
        setListening(false);
        setTranscript("");
      }),
      recognizer.addListener("error", (e) => {
        setListening(false);
        setTranscript("");
        setError(errorText(e.error));
      }),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [recognizer]);

  const start = useCallback(async () => {
    if (!recognizer) return;
    setError(null);
    const permission = await recognizer.requestPermissionsAsync();
    if (!permission.granted) {
      setError(SETTINGS_HINT);
      return;
    }
    recognizer.start({ lang: "en-US", interimResults: true });
    setListening(true);
  }, [recognizer]);

  const stop = useCallback(() => {
    recognizer?.stop();
    setListening(false);
  }, [recognizer]);

  return { available, listening, transcript, error, start, stop };
}
