"""Emotion names shared by the AI, the website and the ESP32.

These are exactly the names the firmware understands in
applyChatEmotionName() (chat_emotions.cpp), which maps them onto its
ChatEmotion enum: NEUTRAL -> resetChatEmotion(), the rest -> setChatEmotion().
"""

EMOTIONS = [
    "NEUTRAL", "HAPPY", "SAD", "ANGRY",
    "CURIOUS", "SURPRISED", "CONFUSED",
    "EXCITED", "EMPATHETIC",
]


def normalize_emotion(value: object) -> str:
    """Returns a valid emotion name; anything unknown becomes NEUTRAL."""
    if isinstance(value, str):
        upper = value.strip().upper()
        if upper in EMOTIONS:
            return upper
    return "NEUTRAL"
