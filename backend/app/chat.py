"""One chat pipeline for both interfaces.

A message typed on the website OR in the ESP32's Serial Monitor goes through
here, so Cyber Buddy is one companion with one conversation:

  1. the message is added to the history and shown to the owner's browsers
  2. the ESP32 shows its "thinking" face, the website a typing indicator
  3. the AI answers (reply + emotion)
  4. the reply goes to the website; reply + emotion go to the ESP32, which shows
     the emotion through its existing setChatEmotion() system
"""

import logging

from .ai import AIClient, AIError
from .hub import Hub
from .personalities import PERSONALITIES

log = logging.getLogger("cyberbuddy.chat")


async def run_chat(hub: Hub, ai: AIClient, message: str, source: str) -> dict:
    """source is "web" or "device". Raises AIError if the AI fails."""
    personality = hub.personality            # fixed for this exchange, even if switched mid-reply
    context = hub.recent_context(personality)
    user_entry = hub.add_history("user", message, source, personality=personality)
    await hub.broadcast_entry(user_entry)
    await hub.broadcast({"type": "thinking", "on": True, "source": source}, owner_only=True)

    if source == "web":
        # The device already shows "thinking" for its own messages.
        await hub.send_to_device({"type": "thinking", "source": "web"})

    log.info("Chat from %s (%d chars)", source, len(message))

    try:
        result = await ai.ask(message, personality=personality, context=context)
    except AIError as error:
        await hub.broadcast({"type": "thinking", "on": False}, owner_only=True)
        await hub.broadcast({"type": "chat_error", "error": str(error), "source": source}, owner_only=True)
        await hub.send_to_device({"type": "chat_error", "error": str(error)})
        raise

    uses_emotions = PERSONALITIES[personality].uses_emotions
    ai_entry = hub.add_history("ai", result.reply, source,
                               result.emotion if uses_emotions else None, personality=personality,
                               mood=result.mood)
    await hub.broadcast({"type": "thinking", "on": False}, owner_only=True)
    await hub.broadcast_entry(ai_entry)

    device_message = {
        "type": "chat_result",
        "reply": result.reply,
        "emotion": result.emotion,
        "source": source,
        "personality": personality,
    }
    if result.mood:
        device_message["mood"] = result.mood       # e.g. KELA: NARAZ / MAAN_GAYA
    delivered = await hub.send_to_device(device_message)

    where = "website" if source == "web" else "Serial Monitor"
    if uses_emotions:
        hub.add_activity(f"Chat via {where}: AI answered with {result.emotion.lower()}")
    elif PERSONALITIES[personality].hidden:
        hub.add_activity(f"Chat via {where}: answered in a secret mode 🔒")
    else:
        mood = f" ({result.mood.replace('_', ' ').lower()})" if result.mood else ""
        hub.add_activity(f"Chat via {where}: answered in {PERSONALITIES[personality].name}{mood}")
    await hub.broadcast_status()
    log.info("AI replied (%s), delivered to device: %s", result.emotion, delivered)

    return {"user": user_entry, "ai": ai_entry, "delivered_to_device": delivered}
