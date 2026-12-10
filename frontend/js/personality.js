// Personality modes: the same ids as backend/app/personalities.py and the
// firmware's personality.h. Full descriptions come from GET /api/personalities;
// these are the fallbacks used until it answers.

export const PERSONALITY_IDS = ["NORMAL", "GF", "ROAST", "CRAZY", "KELA", "AMMI", "SHAYAR", "USTAD", "SECRET"];

export const PERSONALITY_FALLBACK = {
  NORMAL: { id: "NORMAL", name: "Normal", tagline: "The friendly companion", uses_emotions: true,
            placeholder: "Message Cyber Buddy… (Enter to send, Shift+Enter for a new line)" },
  GF:     { id: "GF", name: "Mehbooba Mode ❤️", tagline: "Your sweet, affectionate partner", uses_emotions: false,
            placeholder: "Say something sweet to her…" },
  ROAST:  { id: "ROAST", name: "Roast Mode", tagline: "Zero mercy, maximum burn", uses_emotions: false,
            placeholder: "Go on, give me something to roast…" },
  CRAZY:  { id: "CRAZY", name: "Crazy Mode", tagline: "Circuits fried, logic optional", uses_emotions: false,
            placeholder: "Feed the chaos…" },
  KELA:   { id: "KELA", name: "Kela Kha Gya Mode 🍌", tagline: "Naraz over nothing, manao me pehle", uses_emotions: false,
            moods: ["NARAZ", "MAAN_GAYA"], placeholder: "Manao usay… (sorry bolo, shayad maan jaye)" },
  AMMI:   { id: "AMMI", name: "Ammi Mode 👩‍🍳", tagline: "Khana khaya? Phone rakho!", uses_emotions: false,
            placeholder: "Ammi se baat karo… (khana kha liya?)" },
  SHAYAR: { id: "SHAYAR", name: "Shayar Mode 🌙", tagline: "Har baat pe ek sher", uses_emotions: false,
            placeholder: "Kuch kaho, shayar jawab dega…" },
  USTAD:  { id: "USTAD", name: "Ustad Mode 📚", tagline: "Seekho, phir quiz do", uses_emotions: false,
            moods: ["TEACHING", "CORRECT", "WRONG"], placeholder: "Kya seekhna hai? Ya quiz ka jawab do…" },
  // A hidden mode is on, and this browser hasn't unlocked it.
  SECRET: { id: "SECRET", name: "Secret Mode 🔒", tagline: "Unlock it on the Modes page", uses_emotions: false,
            placeholder: "Message Cyber Buddy…" },
};

export function isSpecial(id) {
  return !!id && id !== "NORMAL" && PERSONALITY_IDS.includes(id);
}

/** The OLED face for a personality (NORMAL has none of its own). */
export function personalityFace(id) {
  return isSpecial(id) ? id : null;
}
