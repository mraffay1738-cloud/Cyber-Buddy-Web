// Emotion names, the same as backend/app/emotions.py and the firmware's chat_emotions.cpp.

export const AI_EMOTIONS = [
  "NEUTRAL", "HAPPY", "SAD", "ANGRY",
  "CURIOUS", "SURPRISED", "CONFUSED",
  "EXCITED", "EMPATHETIC",
];

/** The OLED face used for an AI emotion. NEUTRAL means "no chat emotion", which is the idle face. */
export function faceFor(emotion) {
  const upper = String(emotion || "").toUpperCase();
  return upper === "NEUTRAL" || !upper ? "IDLE" : upper;
}

/** Every face the firmware can draw, with where it comes from. */
export const FACE_INFO = {
  IDLE:       { text: "Default face. Blinks and looks around, and turns the head with the servo.", from: "idle" },
  HAPPY:      { text: "Big smile and a little bounce.", from: "touch · AI" },
  SAD:        { text: "Drooping eyes and a frown.", from: "touch · AI" },
  ANGRY:      { text: "Slanted brows and a shake.", from: "touch · AI" },
  SLEEPING:   { text: "Closed eyes and floating Zs after 60 s alone.", from: "sleep" },
  CURIOUS:    { text: "One eye bigger, looking around.", from: "AI" },
  SURPRISED:  { text: "Wide eyes and an open mouth.", from: "AI" },
  CONFUSED:   { text: "Uneven eyes and a wavy mouth.", from: "AI" },
  EXCITED:    { text: "Sparkly eyes and a wide grin.", from: "AI" },
  EMPATHETIC: { text: "Soft eyes, gentle smile.", from: "AI" },
  THINKING:   { text: "Eyes up, dots moving while the AI answers.", from: "thinking" },
};

/**
 * Which layer of the firmware's expression controller is in charge.
 * Mirrors updateExpression(): personality > touch > sleep > thinking > chat > idle.
 */
export function activeLayer(report) {
  if (!report) return null;
  const personality = String(report.personality || "NORMAL").toUpperCase();
  if (personality !== "NORMAL") return "personality";
  const mood = String(report.mood || "").toUpperCase();
  if (["HAPPY", "SAD", "ANGRY"].includes(mood)) return "touch";
  if (mood === "SLEEPING") return "sleep";
  if (report.thinking) return "thinking";
  const chat = String(report.chat_emotion || "NEUTRAL").toUpperCase();
  if (chat && chat !== "NEUTRAL") return "chat";
  return "idle";
}

export const LAYER_TEXT = {
  personality: "A personality mode is on: its own face replaces the rest",
  touch: "Someone touched a pad",
  sleep: "Asleep: no interaction for a while",
  thinking: "Waiting for the AI to answer",
  chat: "Showing the last AI reply's emotion",
  idle: "Idle: blinking and looking around",
};
